import { ReplitConnectors } from "@replit/connectors-sdk";
import { access,allowed,pool,fail,audit,uuid,recordById,documentById,visible,row,moduleFor } from "./core";
import { Router,type IRouter } from "express";
import { SaveControlAlertBody,SaveControlAlertResponse,ListControlAlertsResponse,ListControlNotificationsResponse } from "@workspace/api-zod";
import { randomUUID } from "node:crypto";

export const connectors=new ReplitConnectors();
export async function verifiedSender(sender:string) {
  if(!sender) return false;
  const response=await connectors.proxy("resend","/domains",{method:"GET"});
  if(!response.ok)fail(503,response.status===401
    ?"A conexão Resend não autorizou a verificação do remetente. Atualize a integração no Replit."
    :"Não foi possível verificar os domínios do Resend.");
  const data=await response.json() as {data?:{name:string;status:string}[]};
  return !!data.data?.some(d=>d.status==="verified"&&sender.split("@")[1]?.toLowerCase()===d.name.toLowerCase());
}
export async function alertTarget(a:Awaited<ReturnType<typeof access>>,alert:Record<string,any>) {
  return alert.target_type==="document"?await documentById(a,alert.target_id):await recordById(a,alert.target_id);
}
type EmailQuery=(sql:string,params?:unknown[])=>Promise<{rows:Record<string,any>[]}>
type ProviderRequest=(path:string,init:{method:string;headers:Record<string,string>;body:string})=>Promise<Response>
type VerifySender=(sender:string)=>Promise<boolean>
const emailQuery:EmailQuery=(sql,params)=>pool.query(sql,params as any) as any;
const providerRequest:ProviderRequest=(path,init)=>connectors.proxy("resend",path,init);
const providerErrorMessage=async(response:Response)=>{
  const raw=await response.text().catch(()=> "");
  try { const parsed=JSON.parse(raw) as {message?:string;name?:string};return String(parsed.message??parsed.name??(raw||`HTTP ${response.status}`)).slice(0,600); }
  catch { return (raw||`HTTP ${response.status}`).slice(0,600); }
};
export function createNotificationSender(deps:{query:EmailQuery;request:ProviderRequest;verifySender:VerifySender;now?:()=>number}) {
  return async function sendNotification(id:string,companyId:string,attemptNumber=1) {
    const result=await deps.query("SELECT n.*,c.sender FROM vc_notifications n JOIN vc_companies c ON c.id=n.company_id WHERE n.id=$1 AND n.company_id=$2",[id,companyId]);
    const n=result.rows[0];if(!n||["accepted","sent"].includes(n.status))return;
    if(attemptNumber>1)await deps.query(`UPDATE vc_notification_attempts SET status='unknown',error=COALESCE(error,'A tentativa anterior terminou sem confirmação registrada.'),finished_at=COALESCE(finished_at,now())
      WHERE notification_id=$1 AND attempt_number<$2 AND status='sending'`,[id,attemptNumber]);
    const inserted=await deps.query(`INSERT INTO vc_notification_attempts(notification_id,attempt_number,recipient,cc,status)
      VALUES($1,$2,$3,$4,'sending') ON CONFLICT(notification_id,attempt_number) DO NOTHING RETURNING id`,
      [id,attemptNumber,n.recipient,JSON.stringify(Array.isArray(n.cc)?n.cc:[])]);
    const attemptId=inserted.rows[0]?.id;
    if(!attemptId){
      const prior=await deps.query("SELECT status FROM vc_notification_attempts WHERE notification_id=$1 AND attempt_number=$2",[id,attemptNumber]);
      if(prior.rows[0]?.status==="accepted")return;
      fail(409,"Esta tentativa já foi registrada e não será enviada novamente.");
    }
    const finish=async(status:string,error:string|null=null,providerId:string|null=null)=>{
      await deps.query("UPDATE vc_notification_attempts SET status=$2,error=$3,provider_id=$4,finished_at=now() WHERE id=$1",[attemptId,status,error,providerId]);
    };
    const message=(e:unknown)=>String(e instanceof Error?e.message:"Falha não identificada").slice(0,600);
    const createdAt=new Date(n.created_at).getTime();
    if(!Number.isFinite(createdAt)||(deps.now??Date.now)()-createdAt>23*60*60*1000){
      const error="Janela segura de reenvio expirada; confira o provedor antes de tentar um novo envio.";
      await finish("blocked",error);fail(422,error);
    }
    let senderVerified=false;
    try { senderVerified=await deps.verifySender(n.sender); }
    catch(e) { await finish("blocked",message(e));throw e; }
    if(!senderVerified){
      const error="Configure um remetente de domínio verificado no Resend.";
      await finish("blocked",error);fail(422,error);
    }
    let response:Response;
    try {
      response=await deps.request("/emails",{method:"POST",headers:{"Content-Type":"application/json","Idempotency-Key":n.idempotency_key},
        body:JSON.stringify({from:n.sender,to:[n.recipient],...(n.cc?.length?{cc:n.cc}:{}),subject:n.subject,text:n.body})});
    }catch(e){await finish("unknown",message(e));throw e;}
    if(!response.ok){
      const providerMessage=await providerErrorMessage(response);
      const retryable=response.status===429||response.status>=500;
      const error=`Resend não aceitou o envio (HTTP ${response.status}): ${providerMessage}`;
      await finish("failed",error);
      fail(retryable?(response.status===429?429:502):422,error);
    }
    let data:{id?:string};
    try { data=await response.json() as {id?:string}; }
    catch(e){await finish("unknown",message(e));throw Object.assign(new Error("Resend retornou uma resposta inválida."),{status:502});}
    if(!data.id){
      const error="Resend respondeu sem confirmar o identificador do envio.";
      await finish("unknown",error);fail(502,error);
    }
    await deps.query("UPDATE vc_notification_attempts SET status='accepted',provider_id=$2,error=null,finished_at=now() WHERE id=$1",[attemptId,data.id]);
    await deps.query("UPDATE vc_notifications SET status='accepted',provider_id=$2,sent_at=now(),error=null WHERE id=$1",[id,data.id]);
  };
}
export const sendNotification=createNotificationSender({query:emailQuery,request:providerRequest,verifySender:verifiedSender});
export function notificationVisibleToAccess(notification:Record<string,any>,a:Awaited<ReturnType<typeof access>>) {
  return notification.company_id===a.companyId&&visible(a,notification.unit_id);
}
export function alertEnabled(alert:Record<string,any>) { return alert.enabled===true; }
export function alertAuthorizedForCompany(alert:Record<string,any>,target:Record<string,any>,member:Record<string,any>,companyId:string) {
  if(alert.company_id!==companyId||target.company_id!==companyId||member.company_id!==companyId)return false;
  return visible({unitIds:member.unit_ids??[]} as any,target.unit_id)&&(!member.modules?.length||member.modules.includes(alert.target_type==="document"?"documents":moduleFor(target.kind)));
}
export function notificationIdempotencyKey(key:string,recipient:string) {
  return `${key}:${recipient.trim().toLowerCase()}`;
}
export async function enqueueNotification(alert:Record<string,any>,target:Record<string,any>,key:string,test=false,recipientOverride?:string[]) {
  const due=String(target.expires_at??target.due_date??"").slice(0,10);
  const title=target.name??target.title;
  for(const recipient of recipientOverride??alert.recipients) {
    const result=await pool.query(`INSERT INTO vc_notifications(company_id,alert_id,unit_id,target_title,recipient,cc,subject,body,idempotency_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id`,
      [alert.company_id,alert.id,target.unit_id,title,recipient,JSON.stringify(test?[]:alert.cc),`${test?"[TESTE] ":""}${alert.subject||`VERDANT CONTROL — ${title}`}`,`${test?"Este é um envio de teste solicitado na plataforma.\n\n":""}${alert.message||"Um prazo ambiental requer sua atenção."}\n\nRegistro: ${title}\nPrazo: ${due||"não informado"}\nResponsável: ${alert.responsible||target.responsible||"não informado"}\n\nConsulte os documentos e valide as informações na plataforma.`,notificationIdempotencyKey(key,recipient)]);
    if(result.rows[0])await pool.query("INSERT INTO vc_jobs(company_id,kind,entity_id) VALUES($1,'email',$2)",[alert.company_id,result.rows[0].id]);
  }
}
const router:IRouter=Router();
router.get("/:companyId/alerts",async(req,res)=>{
  const a=await access(req);allowed(a,"documents");
  const all=await pool.query("SELECT * FROM vc_alerts WHERE company_id=$1 ORDER BY created_at DESC",[a.companyId]);
  const visibleAlerts=[];for(const alert of all.rows){try{await alertTarget(a,alert);visibleAlerts.push(row(alert));}catch(e){if((e as any).status!==403&&(e as any).status!==404)throw e;}}
  res.json(ListControlAlertsResponse.parse(visibleAlerts));
});
router.post("/:companyId/alerts",async(req,res)=>{
  const a=await access(req);const d=SaveControlAlertBody.parse(req.body);allowed(a,d.targetType==="document"?"documents":"obligations",true);
  const target=await alertTarget(a,{target_type:d.targetType,target_id:d.targetId});
  if(!target.expires_at&&!target.due_date)fail(400,"Informe o vencimento do documento ou registro antes de configurar alertas.");
  if(d.id){const old=await pool.query("SELECT * FROM vc_alerts WHERE id=$1 AND company_id=$2",[uuid.parse(d.id),a.companyId]);if(!old.rows[0])fail(404,"Alerta não encontrado.");await alertTarget(a,old.rows[0]);if(old.rows[0].target_type!==d.targetType||old.rows[0].target_id!==d.targetId)fail(409,"Não é possível mover um alerta para outro alvo.");}
  const r=await pool.query(`INSERT INTO vc_alerts(id,company_id,target_type,target_id,offsets,recipients,cc,frequency,responsible,subject,message,enabled,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
    ON CONFLICT(company_id,target_type,target_id) DO UPDATE SET offsets=EXCLUDED.offsets,recipients=EXCLUDED.recipients,cc=EXCLUDED.cc,frequency=EXCLUDED.frequency,responsible=EXCLUDED.responsible,subject=EXCLUDED.subject,message=EXCLUDED.message,enabled=EXCLUDED.enabled WHERE $14::uuid IS NULL OR vc_alerts.id=EXCLUDED.id RETURNING *`,
    [d.id??randomUUID(),a.companyId,d.targetType,d.targetId,JSON.stringify([...new Set(d.offsets)]),JSON.stringify([...new Set(d.recipients.map(x=>x.toLowerCase()))]),JSON.stringify([...new Set((d.cc??[]).map(x=>x.toLowerCase()))]),d.frequency??"once",d.responsible??"",d.subject??"",d.message??"",d.enabled??true,a.userId,d.id??null]);
  if(!r.rows[0])fail(409,"Não é possível alterar o alvo de um alerta existente.");
  await audit(a,"Configurou alerta",target.name??target.title,target.unit_id,"documents");
  res.status(201).json(SaveControlAlertResponse.parse(row(r.rows[0])));
});
router.post("/:companyId/alerts/:id/test",async(req,res)=>{
  const a=await access(req);allowed(a,"documents",true);const r=await pool.query("SELECT * FROM vc_alerts WHERE id=$1 AND company_id=$2",[uuid.parse(req.params.id),a.companyId]);if(!r.rows[0])fail(404,"Alerta não encontrado.");
  const alert=r.rows[0];if(!alertEnabled(alert))fail(409,"Ative a regra antes de solicitar um teste.");
  const target=await alertTarget(a,alert);
  await enqueueNotification(alert,target,`test:${randomUUID()}`,true,[a.email]);
  await audit(a,"Solicitou envio real de teste",target.name??target.title,target.unit_id,"documents");res.status(202).json({message:`Teste real enfileirado somente para ${a.email}. A fila não confirma aceitação pelo provedor nem entrega na caixa postal; consulte o histórico para ver o resultado.`});
});
router.get("/:companyId/notifications",async(req,res)=>{
  const a=await access(req);allowed(a,"documents");
  const r=await pool.query("SELECT * FROM vc_notifications WHERE company_id=$1 ORDER BY created_at DESC LIMIT 500",[a.companyId]);
  const notifications=r.rows.filter(n=>notificationVisibleToAccess(n,a));
  const ids=notifications.map(n=>n.id);
  const attempts=ids.length?await pool.query("SELECT notification_id,attempt_number,recipient,cc,status,provider_id,error,started_at,finished_at FROM vc_notification_attempts WHERE notification_id=ANY($1::uuid[]) ORDER BY started_at DESC,attempt_number DESC",[ids]):{rows:[]};
  const grouped=new Map<string,Record<string,any>[]>();
  for(const attempt of attempts.rows){const key=String(attempt.notification_id);const list=grouped.get(key)??[];list.push(attempt);grouped.set(key,list);}
  res.json(ListControlNotificationsResponse.parse(notifications.map(n=>({...row(n),attempts:(grouped.get(String(n.id))??[]).map(({attempt_number,recipient,cc,status,provider_id,error,started_at,finished_at})=>row({attempt_number,recipient,cc,status,provider_id,error,started_at,finished_at}))}))));
});
export default router;
