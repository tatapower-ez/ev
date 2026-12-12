'use strict';
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const Razorpay = require('razorpay');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const DB_FILE = path.join(DATA_DIR, 'records.json');
const FEE = Object.freeze({ feeId: 'ev_application_processing_fee_v1', amount: 120000, currency: 'INR', displayAmount: 1200, taxNote: process.env.FEE_TAX_NOTE || 'Inclusive of applicable taxes' }); // amount is paise
const razorpay = process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET
  ? new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET }) : null;
let db = { applications: {}, payments: {}, webhookEvents: {} };
let writeChain = Promise.resolve();

async function loadDb() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try { db = JSON.parse(await fs.readFile(DB_FILE, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; await persist(); }
  db.applications ||= {}; db.payments ||= {}; db.webhookEvents ||= {};
}
function persist() {
  writeChain = writeChain.then(async () => {
    const tmp = DB_FILE + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
    await fs.rename(tmp, DB_FILE);
  });
  return writeChain;
}
const id = prefix => `${prefix}_${crypto.randomUUID()}`;
const clean = (v, depth=0) => {
  if (depth > 5) return null;
  if (typeof v === 'string') return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, 5000);
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v)) return v.slice(0, 100).map(x => clean(x, depth+1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k,val] of Object.entries(v).slice(0, 300)) {
      if (/password|pin|otp|aadhaar|aadhar|cardnumber|cvv|secret/i.test(k)) continue;
      out[String(k).slice(0,100)] = clean(val, depth+1);
    }
    return out;
  }
  return null;
};
const apiLimiter = rateLimit({ windowMs: 15*60*1000, limit: 100, standardHeaders: 'draft-7', legacyHeaders: false });
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { "script-src": ["'self'", "https://checkout.razorpay.com"], "style-src": ["'self'", "'unsafe-inline'"], "connect-src": ["'self'", "https://api.razorpay.com", "https://checkout.razorpay.com"], "frame-src": ["'self'", "https://*.razorpay.com"], "img-src": ["'self'", "data:", "https:"] } } }));
app.use('/api', apiLimiter);
// Razorpay webhook needs exact raw bytes before JSON parser.
app.post('/api/payments/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req,res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const sig = req.get('x-razorpay-signature');
  if (!secret || !sig || !Buffer.isBuffer(req.body)) return res.sendStatus(401);
  const expected = crypto.createHmac('sha256', secret).update(req.body).digest('hex');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return res.sendStatus(401);
  let event; try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
  const eventId = event.id || crypto.createHash('sha256').update(req.body).digest('hex');
  if (db.webhookEvents[eventId]) return res.status(200).json({ received: true, duplicate: true });
  try {
    const entity = event.payload?.payment?.entity;
    if (entity && (event.event === 'payment.captured' || event.event === 'order.paid')) {
      const payment = Object.values(db.payments).find(p => p.gatewayOrderId === entity.order_id);
      if (payment && entity.amount === FEE.amount && entity.currency === FEE.currency && entity.status === 'captured') {
        payment.status = 'paid'; payment.gatewayPaymentId = entity.id; payment.paidAt = new Date().toISOString();
        const application = db.applications[payment.applicationReference];
        if (application) { application.status = 'paid'; application.receiptReference ||= id('receipt'); application.paidAt = payment.paidAt; }
      }
    }
    db.webhookEvents[eventId] = { receivedAt: new Date().toISOString(), event: event.event };
    await persist(); return res.status(200).json({ received: true });
  } catch (e) { console.error('Webhook handling error', e.message); return res.sendStatus(500); }
});
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/api/health', (req,res)=>res.json({ status:'ok', paymentGateway: razorpay ? 'configured' : 'not_configured' }));
app.get('/api/application/fee', (req,res)=>{ res.set('Cache-Control','no-store'); res.json({ feeId:FEE.feeId, amount:FEE.displayAmount, currency:FEE.currency, taxNote:FEE.taxNote }); });

app.post('/api/ev-applications', async (req,res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || !req.body.application || typeof req.body.application !== 'object') return res.status(400).json({ error:'Application payload is required.' });
    const applicant = clean(req.body.application);
    const reference = id('EVAPP');
    db.applications[reference] = { reference, application: applicant, status:'pending_payment', createdAt:new Date().toISOString(), feeId:FEE.feeId, amount:FEE.displayAmount, currency:FEE.currency };
    await persist();
    res.status(201).json({ applicationReference:reference, status:'pending_payment', paymentUrl:`/payment.html?applicationReference=${encodeURIComponent(reference)}` });
  } catch (e) { console.error(e); res.status(500).json({ error:'Could not save application.' }); }
});
app.get('/api/ev-applications/:reference/status', (req,res)=>{
  const a=db.applications[req.params.reference]; if(!a) return res.sendStatus(404);
  const payment=Object.values(db.payments).find(p=>p.applicationReference===a.reference);
  res.set('Cache-Control','no-store').json({ applicationReference:a.reference, status:a.status, paymentStatus:payment?.status||'not_started', receiptReference:a.status==='paid'?a.receiptReference:null, paidAt:a.paidAt||null });
});
app.post('/api/payments/orders', async (req,res)=>{
  try {
    if (!razorpay) return res.status(503).json({ error:'Payment gateway is not configured. Set Razorpay credentials in .env.' });
    if (req.body?.feeId !== FEE.feeId) return res.status(400).json({ error:'Invalid fee selection.' });
    const ref=String(req.body.applicationReference||''); const application=db.applications[ref];
    if (!application) return res.status(404).json({ error:'Application reference not found. Submit the application first.' });
    if (application.status==='paid') return res.status(409).json({ error:'This application is already paid.' });
    // Reuse existing still-open order to reduce accidental duplicate checkout.
    const existing=Object.values(db.payments).find(p=>p.applicationReference===ref && p.status==='created');
    if(existing) return res.json({ checkoutUrl:null, checkout:'razorpay', keyId:process.env.RAZORPAY_KEY_ID, orderId:existing.gatewayOrderId, amount:FEE.amount, currency:FEE.currency, applicationReference:ref });
    const order=await razorpay.orders.create({ amount:FEE.amount, currency:FEE.currency, receipt:ref.slice(0,40), notes:{ applicationReference:ref, feeId:FEE.feeId } });
    const paymentId=id('PAY'); db.payments[paymentId]={ paymentId, applicationReference:ref, gatewayOrderId:order.id, amount:FEE.amount, currency:FEE.currency, status:'created', createdAt:new Date().toISOString() };
    application.paymentId=paymentId; await persist();
    res.status(201).json({ checkoutUrl:null, checkout:'razorpay', keyId:process.env.RAZORPAY_KEY_ID, orderId:order.id, amount:order.amount, currency:order.currency, applicationReference:ref });
  } catch(e) { console.error('Order creation failed',e.message); res.status(500).json({ error:'Unable to create gateway order.' }); }
});
app.post('/api/payments/verify', async (req,res)=>{
  try {
    if(!razorpay) return res.status(503).json({error:'Payment gateway is not configured.'});
    const { applicationReference, razorpay_order_id, razorpay_payment_id, razorpay_signature }=req.body||{};
    if(!applicationReference||!razorpay_order_id||!razorpay_payment_id||!razorpay_signature) return res.status(400).json({error:'Missing checkout verification fields.'});
    const record=Object.values(db.payments).find(p=>p.applicationReference===applicationReference && p.gatewayOrderId===razorpay_order_id);
    if(!record) return res.status(404).json({error:'Order not found for this application.'});
    const expected=crypto.createHmac('sha256',process.env.RAZORPAY_KEY_SECRET).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest('hex');
    if(razorpay_signature.length!==expected.length || !crypto.timingSafeEqual(Buffer.from(razorpay_signature),Buffer.from(expected))) return res.status(400).json({error:'Payment signature validation failed.'});
    const payment=await razorpay.payments.fetch(razorpay_payment_id);
    if(payment.order_id!==record.gatewayOrderId || payment.amount!==FEE.amount || payment.currency!==FEE.currency || !['captured'].includes(payment.status)) return res.status(409).json({error:'Gateway payment is not captured or does not match the expected amount.'});
    record.status='paid'; record.gatewayPaymentId=payment.id; record.paidAt=new Date().toISOString();
    const application=db.applications[applicationReference]; application.status='paid'; application.receiptReference ||= id('receipt'); application.paidAt=record.paidAt;
    await persist(); res.json({ verified:true, status:'paid', applicationReference, receiptReference:application.receiptReference, paidAt:application.paidAt });
  } catch(e) { console.error('Verification failed',e.message); res.status(500).json({error:'Could not verify payment with gateway.'}); }
});
app.get('/api/payments/status/:applicationReference', (req,res)=>{
  const appRec=db.applications[req.params.applicationReference]; if(!appRec) return res.sendStatus(404);
  const p=Object.values(db.payments).find(x=>x.applicationReference===appRec.reference);
  res.set('Cache-Control','no-store').json({ status:appRec.status, paymentStatus:p?.status||'not_started', receiptReference:appRec.status==='paid'?appRec.receiptReference:null, paidAt:appRec.paidAt||null });
});
app.use((err,req,res,next)=>{ console.error(err); res.status(500).json({error:'Unexpected server error.'}); });
loadDb().then(()=>app.listen(PORT,()=>console.log(`EV application server listening on http://localhost:${PORT}`))).catch(e=>{console.error('Startup failed',e);process.exit(1)});
