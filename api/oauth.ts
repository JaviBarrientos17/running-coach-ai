import { ISSUER, RESOURCE, allowedClientRedirect, CALLBACK, SCOPE, OFFLINE_SCOPE, requestedScope, OWNER, random, hash, validOpaque, equal, pkce, put, get, take, remove, activeSession, issueTokens, resourceValid, type Client, type Grant, type Pending, type Session } from "../lib/oauth.js";
import { enforceLimit, ipOf, handleLimit } from "../lib/ratelimit.js";
const cookieName = "__Host-rc-oauth";
const cookie = (v: string, seconds: number) => cookieName+"="+v+"; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age="+seconds;
const authorizationMetadata = {
  issuer: ISSUER,
  authorization_endpoint: ISSUER+"/api/auth/authorize",
  token_endpoint: ISSUER+"/api/auth/token",
  registration_endpoint: ISSUER+"/api/auth/register",
  revocation_endpoint: ISSUER+"/api/auth/revoke",
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code","refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none","client_secret_basic","client_secret_post"],
  revocation_endpoint_auth_methods_supported: ["none","client_secret_basic","client_secret_post"],
  scopes_supported: [SCOPE, OFFLINE_SCOPE],
  authorization_response_iss_parameter_supported: true,
};
function error(res:any,status:number,name:string){return res.status(status).json({error:name});}
function redirect(res:any,url:string){res.setHeader("Location",url);return res.status(302).end();}
function callback(res:any,grant:Grant,fields:Record<string,string>) {
  const url=new URL(grant.redirect);
  for(const [k,v] of Object.entries(fields))url.searchParams.set(k,v);
  url.searchParams.set("iss",ISSUER);
  if(grant.state!==undefined)url.searchParams.set("state",grant.state);
  return redirect(res,url.toString());
}
function form(req:any):Record<string,any> {
  const b=req.body;
  if(typeof b==="string")return Object.fromEntries(new URLSearchParams(b));
  if(Buffer.isBuffer(b))return Object.fromEntries(new URLSearchParams(b.toString("utf8")));
  return b && typeof b==="object" && !Array.isArray(b)?b:{};
}
async function authenticateClient(req:any,body:Record<string,any>) {
  let id=body.client_id, secret=body.client_secret, method="none";
  if(typeof req.headers.authorization==="string") {
    const m=/^Basic ([A-Za-z0-9+/=]+)$/i.exec(req.headers.authorization);
    if(!m || id!==undefined || secret!==undefined)return null;
    const raw=Buffer.from(m[1],"base64").toString("utf8"), split=raw.indexOf(":");
    if(split<0)return null;
    try{id=decodeURIComponent(raw.slice(0,split).replace(/\+/g," "));secret=decodeURIComponent(raw.slice(split+1).replace(/\+/g," "));}catch{return null;}
    method="client_secret_basic";
  } else if(secret!==undefined) method="client_secret_post";
  if(!validOpaque(id))return null;
  const client=await get<Client>("client",id);
  if(!client || client.method!==method)return null;
  if(method!=="none" && (!validOpaque(secret) || !client.secretHash || !equal(hash(secret),client.secretHash)))return null;
  return {id,client};
}
export default async function handler(req:any,res:any){
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("X-Content-Type-Options","nosniff");
  const route=req.query.route;
  if(route==="metadata" && req.method==="GET")return res.json(authorizationMetadata);
  if(route==="resource" && req.method==="GET")return res.json({resource:RESOURCE,authorization_servers:[ISSUER],scopes_supported:[SCOPE],bearer_methods_supported:["header"]});
  try {
    if(route==="register" && req.method==="POST"){
      await enforceLimit("registration",ipOf(req));
      const b=form(req);
      const method=b.token_endpoint_auth_method??"client_secret_basic";
      const clientRedirect = Array.isArray(b.redirect_uris) && b.redirect_uris.length===1 ? b.redirect_uris[0] : undefined;
      if(!allowedClientRedirect(clientRedirect))return error(res,400,"invalid_redirect_uri");
      if(!["none","client_secret_basic","client_secret_post"].includes(method))return error(res,400,"invalid_client_metadata");
      if(b.grant_types!==undefined&&(!Array.isArray(b.grant_types)||!b.grant_types.includes("authorization_code")||b.grant_types.some((x:unknown)=>x!=="authorization_code"&&x!=="refresh_token")))return error(res,400,"invalid_client_metadata");
      const id=random(), secret=method==="none"?undefined:random();
      await put<Client>("client",id,{redirect:clientRedirect,method, ...(secret?{secretHash:hash(secret)}:{})});
      return res.status(201).json({client_id:id,client_id_issued_at:Math.floor(Date.now()/1000),...(secret?{client_secret:secret,client_secret_expires_at:0}:{}),redirect_uris:[clientRedirect],token_endpoint_auth_method:method,grant_types:["authorization_code","refresh_token"],response_types:["code"],scope:SCOPE});
    }
    if(route==="authorize" && req.method==="GET"){
      await enforceLimit("login",ipOf(req));
      const q=req.query;
      if(!validOpaque(q.client_id))return error(res,400,"invalid_client");
      const client=await get<Client>("client",q.client_id);
      if(!client||q.redirect_uri!==client.redirect)return error(res,400,"invalid_redirect_uri");
      const grant:Grant={clientId:q.client_id,redirect:client.redirect,challenge:typeof q.code_challenge==="string"?q.code_challenge:"",resource:RESOURCE,scope:SCOPE,...(typeof q.state==="string"&&q.state.length<=1024?{state:q.state}:{})};
      if(q.state!==undefined&&grant.state===undefined)return error(res,400,"invalid_request");
      if(q.response_type!=="code" || q.code_challenge_method!=="S256" || !validOpaque(grant.challenge) || !resourceValid(q.resource))return callback(res,grant,{error:"invalid_request"});
      const scope=requestedScope(q.scope);
      if(!scope)return callback(res,grant,{error:"invalid_scope"});
      grant.scope=scope;
      if(!process.env.GITHUB_CLIENT_ID||!process.env.GITHUB_CLIENT_SECRET)return callback(res,grant,{error:"server_error"});
      const state=random(), browser=random();
      await put<Pending>("state",state,{...grant,cookieHash:hash(browser)},600);
      res.setHeader("Set-Cookie",cookie(browser,600));
      const url=new URL("https://github.com/login/oauth/authorize");
      url.search=new URLSearchParams({client_id:process.env.GITHUB_CLIENT_ID,redirect_uri:CALLBACK,state,scope:""}).toString();
      return redirect(res,url.toString());
    }
    if(route==="callback"&&req.method==="GET"){
      const q=req.query;
      if(!validOpaque(q.state))return error(res,400,"invalid_request");
      const pending=await get<Pending>("state",q.state);
      const browser=String(req.headers.cookie??"").split(";").map((s:string)=>s.trim()).find((s:string)=>s.startsWith(cookieName+"="))?.slice(cookieName.length+1);
      if(!pending||!validOpaque(browser)||!equal(hash(browser),pending.cookieHash))return error(res,400,"invalid_request");
      const grant=await take<Pending>("state",q.state);
      if(!grant)return error(res,400,"invalid_request");
      res.setHeader("Set-Cookie",cookie("",0));
      if(typeof q.code!=="string"||q.code.length>1024||q.error)return callback(res,grant,{error:"access_denied"});
      try {
        const response=await fetch("https://github.com/login/oauth/access_token",{method:"POST",headers:{Accept:"application/json","Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:process.env.GITHUB_CLIENT_ID!,client_secret:process.env.GITHUB_CLIENT_SECRET!,code:q.code,redirect_uri:CALLBACK}),signal:AbortSignal.timeout(10000),redirect:"error"});
        const token=await response.json();
        if(!response.ok||typeof token.access_token!=="string")return callback(res,grant,{error:"access_denied"});
        const user=await fetch("https://api.github.com/user",{headers:{Authorization:"Bearer "+token.access_token,Accept:"application/vnd.github+json","User-Agent":"running-coach-ai"},signal:AbortSignal.timeout(10000),redirect:"error"});
        const identity=await user.json();
        if(!user.ok||String(identity.id)!==OWNER)return callback(res,grant,{error:"access_denied"});
        const code=random();
        await put<Grant>("code",code,grant,180);
        return callback(res,grant,{code});
      } catch {return callback(res,grant,{error:"server_error"});}
    }
    if((route==="token"||route==="revoke")&&req.method==="POST"){
      await enforceLimit("token",ipOf(req));
      const b=form(req);
      const authenticated=await authenticateClient(req,b);
      if(!authenticated){res.setHeader("WWW-Authenticate","Basic");return error(res,401,"invalid_client");}
      const {id}=authenticated;
      if(route==="revoke"){
        const session=await activeSession("access",b.token)??await activeSession("refresh",b.token);
        if(session&&session.clientId===id)await remove("family",session.family);
        return res.status(200).end();
      }
      if(!resourceValid(b.resource))return error(res,400,"invalid_target");
      if(b.grant_type==="authorization_code"){
        if(!validOpaque(b.code))return error(res,400,"invalid_grant");
        const grant=await get<Grant>("code",b.code);
        if(!grant||grant.clientId!==id||b.redirect_uri!==grant.redirect||!pkce(b.code_verifier,grant.challenge))return error(res,400,"invalid_grant");
        if(!await take<Grant>("code",b.code))return error(res,400,"invalid_grant");
        return res.json(await issueTokens(grant));
      }
      if(b.grant_type==="refresh_token"){
        const session=await activeSession("refresh",b.refresh_token);
        if(!session||session.clientId!==id)return error(res,400,"invalid_grant");
        const scope=b.scope===undefined?session.scope:requestedScope(b.scope);
        if(!scope||(scope!==SCOPE&&scope!==session.scope))return error(res,400,"invalid_scope");
        if(!await take<Session>("refresh",b.refresh_token))return error(res,400,"invalid_grant");
        return res.json(await issueTokens({...session,scope},session.family));
      }
      return error(res,400,"unsupported_grant_type");
    }
    return error(res,405,"method_not_allowed");
  } catch(e){if(!handleLimit(e,res))return error(res,503,"temporarily_unavailable");}
}
