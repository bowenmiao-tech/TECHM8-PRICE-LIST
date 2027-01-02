type Json = Record<string, any>;
const cors = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-staff-session','Access-Control-Allow-Methods':'GET, POST, OPTIONS'};
function reply(data: unknown,status=200){return new Response(JSON.stringify(data),{status,headers:{...cors,'Content-Type':'application/json'}});}
function config(){const url=Deno.env.get('SUPABASE_URL');const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');if(!url||!key)throw new Error('Receiving service is not configured.');return {url,headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'}};}
async function rpc(name:string,args:Json){const {url,headers}=config();const response=await fetch(`${url}/rest/v1/rpc/${name}`,{method:'POST',headers,body:JSON.stringify(args)});const data=await response.json();if(!response.ok||data.ok===false)throw new Error(data.message||'Receiving request failed.');return data;}
Deno.serve(async request=>{
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 if(!['GET','POST'].includes(request.method))return reply({ok:false,message:'Method not allowed.'},405);
 const token=request.headers.get('x-staff-session');if(!token)return reply({ok:false,message:'Staff session is required.'},401);
 try{
  const url=new URL(request.url);
  if(Number(request.headers.get('content-length'))>40000)return reply({ok:false,message:'Receiving record is too large.'},413);
  const payload=request.method==='GET'?Object.fromEntries(url.searchParams):await request.json();
  if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('Invalid receiving payload.');
  if(!String(payload.store_code||'').trim()||!String(payload.ticket_code||'').trim())throw new Error('Store and repair ticket are required.');
  if(JSON.stringify(payload).length>40000)throw new Error('Receiving record is too large.');
  const data=await rpc(request.method==='GET'?'get_pos_repair_device_receivings':'receive_pos_repair_device',{session_token:token,payload});
  if(request.method==='GET'){
   const {url:base,headers}=config();
   for(const record of data.receivings||[])for(const photo of record.photos||[]){
    const path=String(photo.storage_path||'').split('/').map(encodeURIComponent).join('/');
    try {
    const signed=await fetch(`${base}/storage/v1/object/sign/repair-ticket-photos/${path}`,{method:'POST',headers,body:JSON.stringify({expiresIn:3600})});
    if(signed.ok){const result=await signed.json();photo.image_url=`${base}/storage/v1${result.signedURL}`;}else photo.unavailable=true;
    } catch { photo.unavailable=true; }
    delete photo.storage_path;
   }
  }
  return reply(data);
 }catch(error){const message=error instanceof Error?error.message:'Receiving request failed.';return reply({ok:false,message},/session|access|another store/i.test(message)?403:400);}
});
