import {serviceDetails} from '@/lib/service-details';
import {ticketOutcome} from '@/lib/tickets';
import {isLedgerRecord} from '@/lib/finance';
import {cancelBooking,deleteFinanceRecord,operatorOutcome,recordManualSale,recordPayment} from '@/lib/transactions';
import {env} from 'cloudflare:workers';
import {owner,sameOrigin} from '@/lib/access';
import {allRecords,one,insert,update,database,event,archiveStale,archivePending} from '@/lib/store';
import {kinds,inquiryStatuses,paymentSummary} from '@/lib/domain';
export const dynamic='force-dynamic';
const json=(v:any,status=200)=>Response.json(v,{status,headers:{'Cache-Control':'no-store'}});
function error(e:any){return json({error:e.message==='AUTH_REQUIRED'?'Please sign in to your private workspace.':e.message},e.message==='AUTH_REQUIRED'?401:400);}
const pageSize=50;
type Activity={id:string;record_id:string;at:string;head?:string};
async function activityPage(ownerId:string,record:string|null,before:string|null,legacy=false){
 const args=[ownerId];
 let filter='e.owner=?';
 if(record){filter+=' AND e.record_id=?';args.push(record);}
 if(before){
  filter+=' AND (e.at,e.rowid)<(SELECT at,rowid FROM events WHERE owner=? AND id=?)';
  args.push(ownerId,before);
 }
 // A record's clear boundary is insertion order, independent of event timestamps.
 // Older open tabs expect activityHeads on the initial feed.
 const head=legacy?', (SELECT id FROM events h WHERE h.owner=e.owner AND h.record_id=e.record_id ORDER BY h.rowid DESC LIMIT 1) AS head':'';
 const {results}=await database().prepare(
  `SELECT e.*${head} FROM events e WHERE ${filter} ORDER BY e.at DESC,e.rowid DESC LIMIT ?`
 ).bind(...args,pageSize+1).all<Activity>();
 const rows=results.slice(0,pageSize);
 const activityHeads=legacy?Object.fromEntries(rows.map(row=>[row.record_id,row.head])):undefined;
 if(legacy)for(const row of rows)delete row.head;
 return {events:rows,activityHeads,next:results.length>pageSize?rows[pageSize-1].id:null};
}
export async function GET(req:Request){
 try{
  const u=await owner(req);
  const params=new URL(req.url).searchParams,view=params.get('view');
  const scheduled=env.HUB_ARCHIVE_ON_SCHEDULE==='true';
  if(!scheduled&&view!=='history'&&view!=='alerts')await archiveStale(u.userId);

  // Read the token BEFORE the payload. A concurrent commit can cause a
  // redundant refresh but cannot label old data with the new revision.
  const readRevision=async()=>{
   const state=await database().prepare('SELECT revision FROM workspace_sync WHERE owner=?').bind(u.userId).first<{revision:number}>();
   return encodeURIComponent(JSON.stringify([u.accountId,u.role,state?.revision??0]));
  };
  const revision=await readRevision();
  const previous=req.headers.get('X-Workspace-Revision');
  if(view==='history'){
   const conflict=()=>json({error:'Workspace changed. Refresh and try again.'},409);
   if(previous!==revision)return conflict();
   const record=params.get('record'),before=params.get('before');
   const head=record&&!before?await database().prepare(
    'SELECT id FROM events WHERE owner=? AND record_id=? ORDER BY rowid DESC LIMIT 1'
   ).bind(u.userId,record).first<{id:string}>():null;
   const page=await activityPage(u.userId,record,before);
   if(await readRevision()!==revision)return conflict();
   return json({...page,head:head?.id??null});
  }
  if(previous===revision&&(view==='sync'||view==='alerts')){
   return new Response(null,{status:204,headers:{'Cache-Control':'no-store'}});
  }
  if(view==='alerts'){
   const {results:alerts}=await database().prepare(
    "SELECT id,status,json_extract(data,'$.name') AS name FROM records WHERE owner=? AND kind='notifications' AND status!='Read'"
   ).bind(u.userId).all();
   return json({revision,alerts});
  }
  const [records,page]=await Promise.all([allRecords(u.userId),activityPage(u.userId,null,null,!view)]);
  return json({records,...page,revision,user:{name:u.displayName,email:u.email,role:u.role,provider:'provider' in u?u.provider:'local'},archiveMode:scheduled?'scheduled':'on_access',integrations:{whatsappConfigured:!!((env as any).META_APP_SECRET||(env as any).WHATSAPP_APP_SECRET)&&!!(env as any).WHATSAPP_PHONE_NUMBER_ID}});
 }catch(e){return error(e);}
}
function clean(data:any){if(!data||typeof data!=='object'||Array.isArray(data)||JSON.stringify(data).length>300000)throw new Error('Invalid record');for(const [k,v] of Object.entries(data)){if(['__proto__','prototype','constructor'].includes(k))throw new Error('Invalid field');if(typeof v==='string'&&v.length>12000)throw new Error('Text is too long');}return data;}
export async function POST(req:Request){try{const u=await owner();sameOrigin(req);const body:any=await req.json(),action=body.action;const all=await allRecords(u.userId);const ref=(id:string,kind:string)=>{const r=all.find(x=>x.id===id&&x.kind===kind);if(!r)throw new Error('Select a valid '+kind+' record');return r;};
 if(action==='clearPending'){
  if(!Array.isArray(body.records)||body.records.some((record:any)=>!record||typeof record.id!=='string'||!Number.isSafeInteger(record.version)||record.version<1))throw new Error('Invalid pending selection');
  if(new Set(body.records.map((record:any)=>record.id)).size!==body.records.length)throw new Error('Invalid pending selection');
  const archived=await archivePending(u.userId,body.records);
  return json({ok:true,archived,skipped:body.records.length-archived});
 }
 if(action==='quickSale'){
 const d=clean(body.data);if(!String(d.customerName||'').trim())throw new Error('Customer name is required');if(!['Laundry','Tour','Bus ticket','Train ticket','SIM / eSIM','Other'].includes(d.service)||!['Cash','Online'].includes(d.method)||!['VND','USD'].includes(d.currency)||!Number.isFinite(Number(d.amount))||Number(d.amount)<=0)throw new Error('Choose service, positive amount, currency and Cash or Online');if(!/^[a-f0-9-]{36}$/.test(body.idempotencyKey||''))throw new Error('Invalid request key');
 const id='sale-'+body.idempotencyKey;
 d.date=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Ho_Chi_Minh'});d.source='manual';
 await recordManualSale(u.userId,id,d,u.displayName);
 return json({ok:true,id});
 }
 if(action==='monthlyExpenses'){
 const month=String(body.month||'');if(!/^\d{4}-\d{2}$/.test(month))throw new Error('Choose month');const at=new Date().toISOString();const statements=[];
 for(const category of ['Electricity','Water']){const raw=body[category.toLowerCase()];if(raw===''||raw==null||!Number.isFinite(Number(raw))||Number(raw)<0)throw new Error('Enter '+category+' (zero is allowed)');const id='utility-'+month+'-'+category;const d={name:category,category,amount:Number(raw),currency:'VND',date:month+'-01',method:'Online',notes:'Monthly utility statement'};statements.push(database().prepare("INSERT INTO records(id,owner,kind,data,status,last_activity,created_at,updated_at,mutation) VALUES(?,?,'expenses',?,'',?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at,version=records.version+1").bind(id,u.userId,JSON.stringify(d),at,at,at,crypto.randomUUID()),event(u.userId,id,'monthly_expense',category+' submitted for '+month));}
 const settings=all.find(r=>r.kind==='settings'),id=settings?.id||crypto.randomUUID(),data={...settings?.data,reviewedMonths:{...settings?.data.reviewedMonths,[month]:at}};statements.push(database().prepare("INSERT INTO records(id,owner,kind,data,status,last_activity,created_at,updated_at,mutation) VALUES(?,?,'settings',?,'',?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at,version=records.version+1").bind(id,u.userId,JSON.stringify(data),at,at,at,crypto.randomUUID()),event(u.userId,id,'expense_review','Monthly review submitted for '+month));await database().batch(statements);return json({ok:true});
 }
 if(action==='save'){
 const kind=body.kind;if(!kinds.includes(kind)||['documents','imports','transactions','notifications','operators','tours'].includes(kind))throw new Error('Invalid module');const d=clean(body.data),existing=body.id?ref(body.id,kind):null;let status=body.status||existing?.status||'';
 if(existing&&body.version!==existing.version)throw new Error('Record changed. Please refresh.');
 if(kind==='customers'&&!String(d.name||'').trim())throw new Error('Name is required');
 if(['inquiries','bookings'].includes(kind)){if(!String(d.customerName||'').trim())throw new Error('Customer name is required');if(d.customerId)ref(d.customerId,'customers');Object.assign(d,serviceDetails(d,all));if(d.travellers!=null&&d.travellers!==''&&(!Number.isInteger(Number(d.travellers))||Number(d.travellers)<1))throw new Error('Travellers must be at least 1');}
 if(kind==='inquiries'){status=status||'New';if(!inquiryStatuses.includes(status))throw new Error('Use Convert or Restore for this status');if(existing?.status==='Converted'||existing?.archivedAt)throw new Error('This inquiry is closed; use Restore if available.');}
 if(kind==='bookings'){status=existing?.status||'Pending Operator';if(!Number.isFinite(Number(d.sellingPrice))||Number(d.sellingPrice)<0)throw new Error('Selling price must be positive or zero');if(existing?.data.inquiryId)d.inquiryId=existing.data.inquiryId;}
 if(kind==='requests'){if(['Cancelled','Completed'].includes(ref(d.bookingId,'bookings').status))throw new Error('Booking is closed');Object.assign(d,serviceDetails(d,all));if(!d.operatorName)throw new Error('Enter operator name');if(existing)throw new Error('Use the request outcome buttons');status='Pending';}
 if(kind==='payments'){if(existing)throw new Error('Payments are immutable. Record a refund instead.');const pb=ref(d.bookingId,'bookings');if(d.type!=='Refund'&&!['Booked','Completed'].includes(pb.status))throw new Error('Confirm BOOKED before recording payment');if(!['Cash','Online'].includes(d.method))throw new Error('Choose Cash or Online');if(!Number.isFinite(Number(d.amount))||Number(d.amount)<=0)throw new Error('Enter a positive payment amount');if(!['Payment','Refund'].includes(d.type))throw new Error('Choose Payment or Refund');if(d.type==='Refund'&&Number(d.amount)>paymentSummary(ref(d.bookingId,'bookings'),all).paid)throw new Error('Refund exceeds the recorded paid amount');d.currency=ref(d.bookingId,'bookings').data.currency||'VND';}
 if(['expenses','transactions'].includes(kind)&&(!Number.isFinite(Number(d.amount))||Number(d.amount)<0))throw new Error('Invalid amount');
 if(['bookings','expenses'].includes(kind)&&!['VND','USD'].includes(d.currency))throw new Error('Choose VND or USD'); if(kind==='bookings'&&existing&&existing.data.currency!==d.currency&&all.some(p=>p.kind==='payments'&&p.data.bookingId===existing.id))throw new Error('A booking with payments cannot change currency');
 if(kind==='payments'){await recordPayment(u.userId,d);return json({ok:true});} if(kind==='settings'&&d.reviewedMonths){for(const month of Object.keys(d.reviewedMonths))if(d.reviewedMonths[month]!==existing?.data.reviewedMonths?.[month])throw new Error('Use monthly expense submission');} if(existing&&JSON.stringify(Object.entries(existing.data).sort(([a],[b])=>a.localeCompare(b)))===JSON.stringify(Object.entries(d).sort(([a],[b])=>a.localeCompare(b)))&&existing.status===status)return json({ok:true}); if(existing)await update(u.userId,existing,d,status,'details_updated','Record details updated');else{const x=insert(u.userId,kind,d,status);await database().batch([x.statement,event(u.userId,x.id,'created','Created '+kind+' record')]);}return json({ok:true});
 }
 const r=await one(u.userId,body.id);
 if(action==='deleteFinanceRecord'){
  if(!isLedgerRecord(r))throw new Error('Select a Finance ledger entry.');
  if(body.version!==r.version||body.createdAt!==r.createdAt)throw new Error('This entry changed. Refresh Finance and try again.');
  const booking=r.kind==='payments'?all.find(item=>item.kind==='bookings'&&item.id===r.data.bookingId):undefined;
  await deleteFinanceRecord(u.userId,r,u.displayName,booking);
  return json({ok:true});
 }
 if(action==='clearActivity'){
  if(typeof body.through!=='string'||!body.through)throw new Error('Select a valid activity');
  // Bound the clear to the confirmed snapshot. A repeated request or a new note is safe.
  const result=await database().prepare(`DELETE FROM events WHERE owner=? AND record_id=? AND rowid<=(
   SELECT rowid FROM events WHERE owner=? AND record_id=? AND id=?
  )`).bind(u.userId,r.id,u.userId,r.id,body.through).run();
  return json({ok:true,cleared:result.meta.changes});
 }
 if(action==='ticketOutcome'){if(body.version!==r.version)throw new Error('Inquiry changed; refresh');if(!['Booked','No Slot','Cancelled'].includes(body.status))throw new Error('Invalid outcome');const data=clean(body.data);Object.assign(data,serviceDetails(data,all));if(body.status==='Booked'&&(!String(body.reference||'').trim()||!String(data.customerName||'').trim()))throw new Error('Record operator confirmation and customer name');if(data.travellers!=null&&(!Number.isInteger(Number(data.travellers))||Number(data.travellers)<1))throw new Error('Invalid passenger count');const bookingId=await ticketOutcome(u.userId,r,data,body.status,String(body.reference||''));return json({ok:true,bookingId});}
 else if(action==='readNotification'){if(r.kind!=='notifications')throw new Error('Not a notification');await update(u.userId,r,r.data,'Read','notification_read','Notification marked read',undefined,false);}
 else if(action==='note'){const note=String(body.note||'').trim();if(!note||note.length>5000)throw new Error('Enter a note (maximum 5000 characters)');if(r.archivedAt||r.status==='Converted')throw new Error('Restore the inquiry before adding activity');await update(u.userId,r,r.data,r.status,'note_added',note);}
 else if(action==='restore'){if(r.kind!=='inquiries'||!r.archivedAt)throw new Error('Inquiry is not archived');await update(u.userId,r,{...r.data,archiveReason:null},r.previousStatus||'New','restored','Inquiry restored; 48-hour timer restarted',{archivedAt:null,previousStatus:null});}
 else if(action==='archive'){if(r.kind!=='inquiries'||r.status==='Converted')throw new Error('Only an unconverted inquiry can be archived');if(r.status==='Waiting Operator'||all.some(b=>b.kind==='bookings'&&b.data.inquiryId===r.id))throw new Error('Inquiry is protected by booking/operator work');await update(u.userId,r,{...r.data,archiveReason:'manual'},'Archived','archived','Manually archived',{archivedAt:new Date().toISOString(),previousStatus:r.status},false);}
 else if(action==='convert'){
 if(r.kind!=='inquiries'||r.archivedAt||r.status==='Converted')throw new Error('Inquiry cannot be converted');if(all.some(x=>x.kind==='bookings'&&x.data.inquiryId===r.id))throw new Error('Booking already exists');
 const at=new Date().toISOString(),mutation=crypto.randomUUID(),b=insert(u.userId,'bookings',{...r.data,inquiryId:r.id,sellingPrice:0,...serviceDetails(r.data,all),currency:'VND',invoiceNo:''},'Pending Operator');
 // Insert booking only if this inquiry is still the expected version; all statements are atomic.
 const q=await database().batch([database().prepare('UPDATE records SET status=?,last_activity=?,updated_at=?,version=version+1,mutation=? WHERE id=? AND owner=? AND version=? AND status!=? AND archived_at IS NULL').bind('Converted',at,at,mutation,r.id,u.userId,r.version,'Converted'),database().prepare('INSERT INTO records(id,owner,kind,data,status,last_activity,created_at,updated_at,mutation) SELECT ?,owner,?,?,?,?,?,?,? FROM records WHERE id=? AND owner=? AND mutation=?').bind(b.id,'bookings',JSON.stringify({...r.data,inquiryId:r.id,sellingPrice:0,...serviceDetails(r.data,all),currency:'VND',invoiceNo:''}),'Pending Operator',at,at,at,mutation,r.id,u.userId,mutation),database().prepare('INSERT INTO events(id,owner,record_id,event,detail,actor,at) SELECT ?,owner,id,?,?,?,? FROM records WHERE id=? AND owner=? AND mutation=?').bind(crypto.randomUUID(),'converted','Converted to booking '+b.id,u.userId,at,r.id,u.userId,mutation),database().prepare('INSERT INTO events(id,owner,record_id,event,detail,actor,at) SELECT ?,owner,id,?,?,?,? FROM records WHERE id=? AND owner=? AND mutation=?').bind(crypto.randomUUID(),'created','Booking created from inquiry '+r.id,u.userId,at,b.id,u.userId,mutation)]);if(!q[0].meta.changes)throw new Error('Inquiry changed; refresh');return json({ok:true,bookingId:b.id});
 }
 else if(action==='outcome'){
 if(r.kind!=='requests'||!['Booked','No Slot','Cancelled'].includes(body.status))throw new Error('Invalid outcome');if(r.status!=='Pending')throw new Error('Request already has an outcome');if(body.status==='Booked'&&!String(body.reference||'').trim())throw new Error('Operator confirmation / reference is required');
 const booking=ref(r.data.bookingId,'bookings');if(['Cancelled','Completed'].includes(booking.status))throw new Error('Booking is closed');await operatorOutcome(u.userId,r,booking,body.status,String(body.reference||'').trim());
 // No Slot and request cancellation never cancel the customer booking.
 }
 else if(action==='bookingStatus'){
  if(r.kind!=='bookings'||!['Completed','Cancelled'].includes(body.status))throw new Error('Invalid status');
  if(body.status==='Completed'){
   if(r.status!=='Booked')throw new Error('Only a confirmed booking can be completed');
   await update(u.userId,r,r.data,'Completed','booking_status','Completed');
  }else{
   const paid=paymentSummary(r,all).paid,method=body.refundMethod;
   if(r.status==='Cancelled'||body.version!==r.version||body.expectedPaid!==paid)throw new Error('Booking or payment changed. Reopen the cancellation form and try again.');
   if(method!=null&&(!['Cash','Online'].includes(method)||paid<=0))throw new Error('Choose Cash or Online');
   await cancelBooking(u.userId,r,paid,method??undefined);
  }
 }
 else throw new Error('Unknown action');return json({ok:true});
 }catch(e){return error(e);}}
