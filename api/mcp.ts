import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { activeSession, unauthorized, OWNER } from "../lib/oauth.js";
import { enforceLimit, ipOf, handleLimit } from "../lib/ratelimit.js";
import { getRedis } from "../lib/redis.js";
import { z } from "zod";
const base = "https://personal.connectapi.garmin.com";
let token = "", expires = 0;
async function authenticate() {
 if (token && Date.now() < expires) return token;
 const key = process.env.GARMIN_API_KEY;
 if (!key) throw Error("Garmin credentials not configured");
 const r = await fetch(base + "/personalapitoken-service/personal-api/personal-api-key/token", {method:"POST",headers:{Authorization:"ApiKey "+key},redirect:"error",signal:AbortSignal.timeout(15000)});
 if (!r.ok) throw Error("Garmin authentication failed: "+r.status);
 const data = await r.json();
 token = data.access_token ?? data.accessToken;
 if (typeof token !== "string" || !token) throw Error("Unexpected Garmin token response");
 expires = Date.now()+ 23*3600000;
 return token;
}
async function read(path:string, params:Record<string,string> = {}) {
 await enforceLimit("garmin",OWNER);
 const url = new URL(path,base);
 for(const [k,v] of Object.entries(params)) url.searchParams.set(k,v);
 for(let i=0;i<2;i++){
 const r=await fetch(url,{headers:{Authorization:"Bearer "+await authenticate()},redirect:"error",signal:AbortSignal.timeout(15000)});
 if(r.status===401 && i===0){token="";expires=0;continue;}
 if(!r.ok) throw Error("Garmin request failed: "+r.status);
 return r.json();
 }
 throw Error("Garmin authentication failed");
}
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const result=(data:unknown)=>({content:[{type:"text" as const,text:JSON.stringify({source:"Garmin Connect",data})}]});
export default async function handler(req:any,res:any){
 res.setHeader("Cache-Control","no-store");
 try {
   const auth = req.headers.authorization;
   const bearer = typeof auth === "string" ? /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(auth)?.[1] : undefined;
   if(!bearer){await enforceLimit("anonymous",ipOf(req));return unauthorized(res);}
   const session=await activeSession("access",bearer);
   if(!session){await enforceLimit("anonymous",ipOf(req));return unauthorized(res);}
   await enforceLimit("mcp",session.subject);
 } catch(e){if(!handleLimit(e,res))res.status(503).json({error:"temporarily_unavailable"});return;}
 if(req.method!=="POST"){res.setHeader("Allow","POST");res.status(405).end();return;}
 const s=new McpServer({name:"running-coach-ai",version:"0.2.0"});
 s.tool("get_running_activities","Recent running activities",{limit:z.number().int().min(1).max(50).default(10)},async({limit})=>result(await read("/activitylist-service/activities/search/activities",{activityType:"running",start:"0",limit:String(limit)})));
 s.tool("get_activity_details","Activity details",{id:z.string().regex(/^\d+$/)},async({id})=>result(await read("/activity-service/activity/"+id)));
 s.tool("get_hrv","Daily HRV",{day:date},async({day})=>result(await read("/hrv-service/hrv/"+day)));
 s.tool("get_heart_rate_zones","Heart rate zones",{},async()=>result(await read("/biometric-service/heartRateZones/v2")));
 s.tool("get_daily_summary","Wellness daily summaries",{day:date},async({day})=>result(await read("/usersummary-service/v2/dailysummaries",{calendarDate:day})));
 s.tool("check_connection","Verify authenticated MCP, Redis and Garmin token exchange without exposing credentials",{},async()=>{
   let redis=false,garmin=false;
   try{redis=(await getRedis().ping())==="PONG";}catch{}
   try{await enforceLimit("garmin",OWNER);await authenticate();garmin=true;}catch{}
   return result({mcp:true,redis,garminToken:garmin});
 });
 const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
 try {await s.connect(transport);await transport.handleRequest(req,res,req.body);}
 finally {await transport.close();await s.close();}
}
