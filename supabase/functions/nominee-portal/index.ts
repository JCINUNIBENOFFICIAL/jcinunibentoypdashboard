import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({success:false,error:"Method not allowed."},405);
 const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!anon||!service)return json({success:false,error:"Server configuration is incomplete."},500);
 const bearer=req.headers.get("Authorization")||"";
 if(!bearer.toLowerCase().startsWith("bearer "))return json({success:false,error:"Sign in to continue."},401);
 const userClient=createClient(url,anon,{global:{headers:{Authorization:bearer}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:{user},error:authError}=await userClient.auth.getUser();
 if(authError||!user||!user.email)return json({success:false,error:"Your session is invalid or has expired."},401);
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
  const body=await req.json(),action=String(body.action||"get");
  const {data:cycle,error:cycleError}=await admin.from("award_cycles").select("id,year").eq("status","active").maybeSingle();
  if(cycleError)throw cycleError;if(!cycle)return json({success:false,error:"There is no active TOYP award cycle."},409);
  const email=user.email.trim().toLowerCase();
  const {data:rows,error:nomineeError}=await admin.from("nominations")
   .select("id,nominee_name,nominee_email,primary_email,category,nominee_phone,whatsapp_contact,faculty,department,nominee_bio,social_media_handle,user_id,stage,cycle_id")
   .eq("cycle_id",cycle.id).eq("stage","finalist")
   .or("user_id.eq."+user.id+",nominee_email.ilike."+email+",primary_email.ilike."+email);
  if(nomineeError)throw nomineeError;
  const matches=rows||[];
  if(matches.length!==1)return json({success:false,error:matches.length?"More than one finalist record matches this account. Please contact the TOYP team.":"No finalist record for the active award year is linked to this account."},404);
  const nominee=matches[0];
  const allowedEmails=[nominee.nominee_email,nominee.primary_email].filter(Boolean).map((v:string)=>String(v).trim().toLowerCase());
  if(!allowedEmails.includes(email))return json({success:false,error:"The signed-in email does not match the finalist record. Contact the TOYP team."},403);
  if(nominee.user_id&&nominee.user_id!==user.id)return json({success:false,error:"This finalist record is already linked to another account. Contact the TOYP team."},409);
  if(action==="get")return json({success:true,nominee:{...nominee,award_year:cycle.year}});
  if(action==="complete"){
   const {error:linkError}=await admin.from("nominations").update({user_id:user.id,invitation_status:"accepted",invitation_accepted_at:new Date().toISOString()}).eq("id",nominee.id).eq("cycle_id",cycle.id);
   if(linkError)throw linkError;
   const {error:roleError}=await admin.from("user_roles").upsert({user_id:user.id,role:"finalist"},{onConflict:"user_id",ignoreDuplicates:true});
   if(roleError)throw roleError;
   const {data:existingProfile,error:profileLookupError}=await admin.from("profiles").select("id").eq("id",user.id).maybeSingle();
   if(profileLookupError)throw profileLookupError;
   if(!existingProfile){const {error:profileInsertError}=await admin.from("profiles").insert({id:user.id,role:"finalist",full_name:nominee.nominee_name});if(profileInsertError)throw profileInsertError;}
   const {data:updated,error:updatedError}=await admin.from("nominations").select("id,nominee_name,nominee_email,category,nominee_phone,whatsapp_contact,faculty,department,nominee_bio,social_media_handle").eq("id",nominee.id).single();
   if(updatedError)throw updatedError;
   return json({success:true,nominee:{...updated,award_year:cycle.year}});
  }
  if(action==="save_profile"){
   const allowed={nominee_phone:String(body.nominee_phone||"").trim().slice(0,40)||null,whatsapp_contact:String(body.whatsapp_contact||"").trim().slice(0,40)||null,faculty:String(body.faculty||"").trim().slice(0,160)||null,department:String(body.department||"").trim().slice(0,160)||null,nominee_bio:String(body.nominee_bio||"").trim().slice(0,3000)||null,social_media_handle:String(body.social_media_handle||"").trim().slice(0,120)||null,updated_at:new Date().toISOString()};
   const {error:saveError}=await admin.from("nominations").update(allowed).eq("id",nominee.id).eq("cycle_id",cycle.id).eq("user_id",user.id);
   if(saveError)throw saveError;return json({success:true});
  }
  return json({success:false,error:"Unsupported action."},400);
 }catch(error){console.error("nominee-portal error:",error);return json({success:false,error:error instanceof Error?error.message:"Unable to process nominee request."},500);}
});