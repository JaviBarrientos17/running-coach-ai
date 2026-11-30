import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { timingSafeEqual } from "node:crypto";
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
 const secret=process.env.MCP_API_KEY;
 const actual=Buffer.from(req.headers.authorization ?? "");
 const expected=Buffer.from("Bearer "+(secret??""));
 if(!secret || actual.length!==expected.length || !timingSafeEqual(actual,expected)){res.status(401).json({error:"Unauthorized"});return;}
 if(req.method!=="POST"){res.status(405).end();return;}
 const s=new McpServer({name:"running-coach-ai",version:"0.1.0"});
 s.tool("get_running_activities","Recent running activities",{limit:z.number().int().min(1).max(50).default(10)},async({limit})=>result(await read("/activitylist-service/activities/search/activities",{activityType:"running",start:"0",limit:String(limit)})));
 s.tool("get_activity_details","Activity details",{id:z.string().regex(/^\d+$/)},async({id})=>result(await read("/activity-service/activity/"+id)));
 s.tool("get_hrv","Daily HRV",{day:date},async({day})=>result(await read("/hrv-service/hrv/"+day)));
 s.tool("get_heart_rate_zones","Heart rate zones",{},async()=>result(await read("/biometric-service/heartRateZones/v2")));
 s.tool("get_daily_summary","Wellness daily summaries",{day:date},async({day})=>result(await read("/usersummary-service/v2/dailysummaries",{calendarDate:day})));
 const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
 try {await s.connect(transport);await transport.handleRequest(req,res,req.body);}
 finally {await transport.close();await s.close();}
}
