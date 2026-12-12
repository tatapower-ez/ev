(()=>{
 const form=document.getElementById('evForm'),pages=[...document.querySelectorAll('[data-page]')],lang=document.getElementById('language');let current=0;
 const translate=()=>{document.documentElement.lang=lang.value;document.querySelectorAll('[data-en]').forEach(el=>{const v=el.dataset[lang.value];if(v!==undefined){if(el.tagName==='INPUT'||el.tagName==='TEXTAREA')el.placeholder=v;else el.textContent=v;}});document.getElementById('pageLabel').textContent=(lang.value==='bn'?'পৃষ্ঠা ':lang.value==='hi'?'पृष्ठ ':'Page ')+(current+1)+(lang.value==='bn'?' / ':' of ')+pages.length;};
 function show(n){current=Math.max(0,Math.min(pages.length-1,n));pages.forEach((p,i)=>p.classList.toggle('hide',i!==current));document.getElementById('prevBtn').disabled=current===0;document.getElementById('nextBtn').disabled=current===pages.length-1;document.getElementById('progressBar').style.width=((current+1)/pages.length*100)+'%';translate();window.scrollTo({top:0,behavior:'smooth'});}
 lang.addEventListener('change',translate);document.getElementById('nextBtn').onclick=()=>{if(current===0&&!form.reportValidity())return;show(current+1)};document.getElementById('prevBtn').onclick=()=>show(current-1);
 const toast=(s)=>{let t=document.getElementById('toast');t.textContent=s;t.style.display='block';setTimeout(()=>t.style.display='none',2600)};
 document.getElementById('reviewBtn').onclick=()=>{const fd=new FormData(form),out=[];for(const [k,v] of fd.entries()){if(v && !k.startsWith('ap_'))out.push(k.replace(/([A-Z])/g,' $1')+': '+v)}document.getElementById('reviewBox').textContent=out.join('\n')||'No information entered.';document.getElementById('appStatus').value='Reviewed in browser — not submitted';toast('Review summary updated');};
 document.getElementById('printBtn').onclick=()=>{document.getElementById('appStatus').value='Applicant copy — payment / submission not server-verified';toast('Printing applicant copy. This is not a verified payment receipt or approval.');window.print();};
 // Connected application backend and payment flow.
 const submitBtn=document.getElementById('submitApplicationBtn');
 async function loadServerFee(){try{const r=await fetch('/api/application/fee',{cache:'no-store'});if(!r.ok)throw Error();const fee=await r.json();document.getElementById('serverFeeAmount').textContent=new Intl.NumberFormat('en-IN',{style:'currency',currency:fee.currency||'INR'}).format(fee.amount);}catch{document.getElementById('serverFeeAmount').textContent='Fee unavailable';}}
 loadServerFee();
 submitBtn.addEventListener('click',async()=>{
   const invalid=[...form.querySelectorAll(':invalid')].find(el=>el.type!=='hidden');if(invalid){const pg=invalid.closest('[data-page]');if(pg)show(Number(pg.dataset.page));invalid.reportValidity();toast('Please complete the required fields.');return;}
   submitBtn.disabled=true;const original=submitBtn.textContent;submitBtn.textContent='Submitting application…';
   try{
     const application={};
     for(const [key,value] of new FormData(form).entries()){
       if(value instanceof File){if(value.name)application[key]={fileName:value.name,fileSize:value.size,fileType:value.type};continue;}
       if(application[key]===undefined)application[key]=value;else if(Array.isArray(application[key]))application[key].push(value);else application[key]=[application[key],value];
     }
     const response=await fetch('/api/ev-applications',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({application})});
     const payload=await response.json().catch(()=>null);if(!response.ok)throw new Error(payload?.error||'Application submission failed.');
     document.getElementById('appStatus').value='Submitted — awaiting payment';
     document.getElementById('paymentStatus').textContent='Application reference: '+payload.applicationReference+' · Awaiting secure payment';
     toast('Application saved. Opening secure payment page…');
     window.location.assign(payload.paymentUrl);
   }catch(err){toast(err.message||'Submission failed. Please retry.');submitBtn.disabled=false;submitBtn.textContent=original;}
 });
 window.EVApplicationIntegration={submitEndpoint:'/api/ev-applications',paymentOrderEndpoint:'/api/payments/orders',verificationEndpoint:'/api/payments/verify'};
 show(0);
})();
