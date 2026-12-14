import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {DatabaseSync} from 'node:sqlite';

// Exercise the real route and persistence code against an isolated SQLite DB.
const sql=new DatabaseSync(':memory:');
for(const p of fs.readdirSync('drizzle').filter(p=>p.endsWith('.sql')).sort())sql.exec(fs.readFileSync('drizzle/'+p,'utf8'));
const d1={prepare(text){let args=[];return {bind(...a){args=a;return this},async first(){return sql.prepare(text).get(...args)||null},async all(){return {results:sql.prepare(text).all(...args)}},async run(){return {meta:{changes:Number(sql.prepare(text).run(...args).changes)}}}}},async batch(stmts){sql.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
function compile(path,imports={}){const out={};new Function('require','exports',ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(name=>{if(name in imports)return imports[name];throw Error('Unexpected import '+name)},out);return out;}
const domain=compile('lib/domain.ts'),details=compile('lib/service-details.ts');
const env={DB:d1},store=compile('lib/store.ts',{'cloudflare:workers':{env},'./domain':domain});
const tickets=compile('lib/tickets.ts',{'./store':store}),transactions=compile('lib/transactions.ts',{'./store':store});
const finance=compile('lib/finance.ts');let loggedIn=true;
const access={async owner(){if(!loggedIn)throw Error('AUTH_REQUIRED');return {userId:'owner',displayName:'QA',role:'staff'}},sameOrigin(req){if(req.headers.get('origin')!==new URL(req.url).origin)throw Error('Invalid request origin')}};
const api=compile('app/api/workspace/route.ts',{'cloudflare:workers':{env},'@/lib/access':access,'@/lib/store':store,'@/lib/domain':domain,'@/lib/finance':finance,'@/lib/tickets':tickets,'@/lib/transactions':transactions,'@/lib/service-details':details});
const post=body=>api.POST(new Request('https://test.local/api/workspace',{method:'POST',headers:{origin:'https://test.local','content-type':'application/json'},body:JSON.stringify(body)}));
const all=()=>store.allRecords('owner');
async function addInquiry(name){assert.equal((await post({action:'save',kind:'inquiries',status:'New',data:{customerName:name,tourName:'Sapa 2D1N',operatorName:'Manual supplier',travellers:2}})).status,200);return (await all()).find(r=>r.kind==='inquiries'&&r.data.customerName===name);}
const i=await addInquiry('Manual booking');
// Nothing has to be pre-loaded in a tour library or operator directory.
assert.equal((await all()).filter(r=>['operators','tours'].includes(r.kind)).length,0);
assert.equal((await post({action:'ticketOutcome',id:i.id,version:i.version,status:'Booked',data:i.data,reference:''})).status,400);
const confirmed=await post({action:'ticketOutcome',id:i.id,version:i.version,status:'Booked',data:i.data,reference:'Confirmed by supplier in Zalo'});
assert.equal(confirmed.status,200);const bookingId=(await confirmed.json()).bookingId;
const b=await store.one('owner',bookingId);assert.equal(b.status,'Booked');assert.equal(b.data.operatorName,'Manual supplier');assert.equal(b.data.tourName,'Sapa 2D1N');
assert.equal((await post({action:'ticketOutcome',id:i.id,version:i.version,status:'Booked',data:i.data,reference:'Retry'})).status,400);
assert.equal((await all()).filter(r=>r.kind==='bookings').length,1);
assert.equal((await post({action:'save',kind:'bookings',id:b.id,version:b.version,data:{...b.data,sellingPrice:1000000,currency:'VND'}})).status,200);
assert.equal((await post({action:'save',kind:'payments',data:{bookingId:b.id,amount:500000,type:'Payment',method:'Cash',date:'2026-11-05'}})).status,200);
assert.equal((await all()).filter(r=>r.kind==='payments').length,1);
// No Slot and Cancel never create confirmed bookings or financial entries.
const unavailable=await addInquiry('No availability');
assert.equal((await post({action:'ticketOutcome',id:unavailable.id,version:unavailable.version,status:'No Slot',data:{...unavailable.data,operatorName:''},reference:''})).status,200);
const kept=await store.one('owner',unavailable.id);assert.equal(kept.status,'Ready to Book');assert.equal(kept.data.operatorAttempts[0].status,'No Slot');
assert.equal((await post({action:'archive',id:kept.id})).status,200);assert.equal((await post({action:'restore',id:kept.id})).status,200);assert.equal((await store.one('owner',kept.id)).status,'Ready to Book');
const cancel=await addInquiry('Cancelled enquiry');
assert.equal((await post({action:'ticketOutcome',id:cancel.id,version:cancel.version,status:'Cancelled',data:cancel.data,reference:''})).status,200);
assert.equal((await all()).filter(r=>r.kind==='bookings').length,1);
// Existing records remain resolvable and present in backups; new writes to
// the retired catalogues/import module are rejected on the server as well.
for(const [id,kind,data] of [['legacy-op','operators',{name:'Legacy supplier'}],['legacy-tour','tours',{name:'Legacy tour',operatorId:'legacy-op'}],['legacy-pos','imports',{name:'Old POS import',amount:999999,currency:'VND',date:'2026-11-05'}]])await store.insert('owner',kind,data,'',id).statement.run();
assert.deepEqual(details.serviceDetails({tourId:'legacy-tour'},await all()),{tourName:'Legacy tour',operatorName:'Legacy supplier'});
for(const kind of ['operators','tours','imports'])assert.equal((await post({action:'save',kind,data:{name:'Disabled module'}})).status,400);
assert.equal((await all()).filter(r=>['operators','tours','imports'].includes(r.kind)).length,3);
assert.equal(finance.monthlyLedger(await all(),'2026-11','VND').some(r=>r.kind==='imports'),false);
// Older pending bookings can still be confirmed with a manually typed supplier.
const pending=store.insert('owner','bookings',{customerName:'Legacy pending',sellingPrice:0,currency:'VND'},'Pending Operator');await pending.statement.run();
assert.equal((await post({action:'save',kind:'requests',data:{bookingId:pending.id,operatorName:'Supplier A'}})).status,200);
const req=(await all()).find(r=>r.kind==='requests');assert.equal((await post({action:'outcome',id:req.id,status:'Booked',reference:'Phone confirmation'})).status,200);
assert.equal((await store.one('owner',pending.id)).data.operatorName,'Supplier A');
assert.equal((await post({action:'save',kind:'requests',data:{bookingId:pending.id,operatorName:'Supplier B'}})).status,200);
const second=(await all()).find(r=>r.kind==='requests'&&r.data.operatorName==='Supplier B');assert.equal((await post({action:'outcome',id:second.id,status:'Booked',reference:'Duplicate supplier'})).status,400);
assert.equal((await store.one('owner',pending.id)).data.operatorName,'Supplier A');

// A booked order with no price yet is still unpaid. Cancelled and fully paid
// orders must never come back to the collection shortcut.
assert.deepEqual(new Set(domain.unpaidBookings(await all()).map(r=>r.id)),new Set([b.id,pending.id]));
const date=finance.hanoiDate(),month=date.slice(0,7),owner='owner';
const pay=(id,amount,type='Payment',method='Online')=>post({action:'save',kind:'payments',data:{bookingId:id,amount,type,method,date}});
const cancelBooking=(booking,expectedPaid,refundMethod)=>post({action:'bookingStatus',id:booking.id,status:'Cancelled',version:booking.version,expectedPaid,refundMethod});
const addBooking=async (name,sellingPrice,currency='VND')=>{
 const r=store.insert(owner,'bookings',{customerName:name,service:'Tour',sellingPrice,currency},'Booked');
 await r.statement.run();
 return store.one(owner,r.id);
};
const paidTour=await addBooking('Paid tour',1000000);
assert.equal((await pay(paidTour.id,700000)).status,200);
assert.equal((await pay(paidTour.id,300000,'Payment','Cash')).status,200);
assert.equal(domain.unpaidBookings(await all()).some(r=>r.id===paidTour.id),false);
assert.equal((await pay(paidTour.id,200000,'Refund')).status,200);
assert.equal(domain.unpaidBookings(await all()).some(r=>r.id===paidTour.id),true);
await assert.rejects(()=>transactions.cancelBooking(owner,paidTour,1000000,'Online'));
assert.equal((await store.one(owner,paidTour.id)).status,'Booked');
assert.equal((await cancelBooking(paidTour,1000000,'Online')).status,400);
assert.equal((await cancelBooking(paidTour,800000,'Online')).status,200);
assert.equal((await cancelBooking(paidTour,800000,'Online')).status,400);
await assert.rejects(()=>transactions.recordPayment(owner,{bookingId:paidTour.id,currency:'VND',amount:100,type:'Payment',method:'Cash'}));
const after=await all(),linked=after.filter(r=>r.kind==='payments'&&r.data.bookingId===paidTour.id);
assert.equal(linked.length,4);
const automaticRefund=linked.find(r=>r.data.source==='booking_cancellation');
assert.deepEqual(automaticRefund.data,{bookingId:paidTour.id,amount:800000,currency:'VND',method:'Online',type:'Refund',date,source:'booking_cancellation'});
assert.equal(after.find(r=>r.id===paidTour.id).status,'Cancelled');
assert.equal(domain.unpaidBookings(after).some(r=>r.id===paidTour.id),false);
const net=items=>items.reduce((sum,r)=>sum+(r.data.type==='Refund'?-1:1)*r.data.amount,0);
assert.equal(net(finance.monthlyLedger(after,month,'VND').filter(r=>r.data.bookingId===paidTour.id)),0);
assert.equal(finance.chartSeries(linked,'1h','VND',Date.now()).reduce((sum,bin)=>sum+bin.value,0),0);
const history=(await d1.prepare('SELECT event,detail FROM events WHERE owner=? AND record_id=?').bind(owner,paidTour.id).all()).results;
assert.equal(history.filter(r=>r.event==='booking_status'&&r.detail==='Cancelled').length,1);
assert.equal(history.filter(r=>r.detail.startsWith('Cancellation refund')).length,1);

// Cancel without refund leaves actual cash intact. Staff can log that refund later.
const held=await addBooking('Pending refund',0.3,'USD');
for(const n of [0.1,0.2])assert.equal((await pay(held.id,n)).status,200);
assert.equal((await cancelBooking(held,0.3)).status,200);
const heldAfter=await all();
assert.equal(heldAfter.find(r=>r.id===held.id).data.refundReview,true);
assert.equal(domain.paymentSummary(held,heldAfter).paid,0.3);
assert.equal(heldAfter.filter(r=>r.kind==='payments'&&r.data.bookingId===held.id).length,2);
assert.equal((await pay(held.id,0.3,'Refund')).status,200);
assert.equal(domain.paymentSummary(held,await all()).paid,0);

assert.equal((await cancelBooking(await store.one(owner,pending.id),0)).status,200);
assert.equal((await all()).some(r=>r.kind==='payments'&&r.data.bookingId===pending.id),false);
// Clearing pending is reversible and skips work changed since confirmation opened.
const clearA=await addInquiry('Clear me');
const clearB=await addInquiry('Clear me too');
const updated=await addInquiry('Received a new message');
const booked=await addInquiry('Already linked to booking');
await store.insert(owner,'bookings',{inquiryId:booked.id},'Booked').statement.run();
const waiting=await addInquiry('Waiting for operator');
await store.update(owner,waiting,waiting.data,'Waiting Operator','status','Waiting for operator');
const protectedRequest=await addInquiry('Has a supplier request');
await store.insert(owner,'requests',{inquiryId:protectedRequest.id},'Pending').statement.run();
const other=store.insert('another-owner','inquiries',{customerName:'Private to other owner'},'New');
await other.statement.run();
await store.update(owner,updated,{...updated.data,quotation:'New customer reply'},'New','customer_response','Reply');
const targets=[clearA,clearB,updated,booked,waiting,protectedRequest].map(({id,version})=>({id,version}));
targets.push({id:other.id,version:1});
const clear=()=>post({action:'clearPending',records:targets});
const result=await clear();
assert.equal(result.status,200);
assert.deepEqual(await result.json(),{ok:true,archived:2,skipped:5});
assert.equal((await store.one(owner,clearA.id)).previousStatus,'New');
assert.equal((await store.one(owner,clearA.id)).status,'Archived');
assert.equal((await store.one(owner,updated.id)).archivedAt,null);
assert.equal((await store.one(owner,booked.id)).archivedAt,null);
assert.equal((await store.one(owner,protectedRequest.id)).archivedAt,null);
assert.equal((await store.one('another-owner',other.id)).archivedAt,null);
assert.equal((await (await clear()).json()).archived,0);
assert.equal((await d1.prepare("SELECT count(*) n FROM events WHERE record_id=? AND event='archived'").bind(clearA.id).first()).n,1);
assert.equal((await post({action:'restore',id:clearA.id})).status,200);
assert.equal((await store.one(owner,clearA.id)).status,'New');
assert.equal((await post({action:'clearPending',records:[targets[0],targets[0]]})).status,400);
assert.equal((await post({action:'clearPending',records:[{id:clearA.id,version:'1'}]})).status,400);
assert.equal(domain.pendingInquiries(await all()).some(record=>record.id===booked.id),false);
assert.equal(domain.pendingInquiries(await all()).some(record=>record.id===protectedRequest.id),false);
const stale=store.insert(owner,'inquiries',{customerName:'Expired inquiry'},'New','qa-stale','2020-01-01T00:00:00.000Z');
await stale.statement.run();
const getWorkspace=()=>api.GET(new Request('https://test.local/api/workspace'));
env.HUB_ARCHIVE_ON_SCHEDULE='true';
const scheduledSnapshot=await (await getWorkspace()).json();
assert.equal(scheduledSnapshot.archiveMode,'scheduled');
assert.equal(scheduledSnapshot.records.find(r=>r.id===stale.id).status,'New');
assert.equal(await store.archiveStale(owner),1);
assert.equal((await store.one(owner,stale.id)).status,'Archived');
await store.insert(owner,'inquiries',{customerName:'Native site inquiry'},'New','qa-stale-native','2020-01-01T00:00:00.000Z').statement.run();
delete env.HUB_ARCHIVE_ON_SCHEDULE;
const nativeSnapshot=await (await getWorkspace()).json();
assert.equal(nativeSnapshot.archiveMode,'on_access');
assert.equal(nativeSnapshot.records.find(r=>r.id==='qa-stale-native').status,'Archived');
// Clear by the confirmed event, including history outside the 1,500-row feed.
const sale=store.insert(owner,'transactions',{customerName:'QA sale',amount:760000,currency:'VND'},'Paid');
await sale.statement.run();
const saleBefore=await store.one(owner,sale.id);
for(let n=0;n<1501;n++)await store.event(owner,sale.id,'note_added','Test '+n).run();
const activitySnapshot=async ()=>(await (await getWorkspace()).json());
const head=(await activitySnapshot()).activityHeads[sale.id];
const clearSale=(through=head)=>post({action:'clearActivity',id:sale.id,through});
await store.event('another-owner',sale.id,'note_added','Private note').run();
const unrelatedCount=()=>sql.prepare('SELECT COUNT(*) AS n FROM events WHERE record_id!=? OR owner!=?').get(sale.id,owner).n;
const otherEvents=unrelatedCount();
assert.equal((await clearSale('different-event')).status,200);
await store.event(owner,sale.id,'note_added','Arrived after confirmation').run();
assert.equal((await (await clearSale()).json()).cleared,1501);
assert.equal((await (await clearSale()).json()).cleared,0);
const remaining=await activitySnapshot();
assert.deepEqual(remaining.events.filter(e=>e.record_id===sale.id).map(e=>e.detail),['Arrived after confirmation']);
assert.equal((await (await clearSale(remaining.activityHeads[sale.id])).json()).cleared,1);
assert.equal((await activitySnapshot()).activityHeads[sale.id],undefined);
assert.deepEqual(await store.one(owner,sale.id),saleBefore);
assert.equal(unrelatedCount(),otherEvents);
assert.equal((await post({action:'note',id:sale.id,note:'Corrected note'})).status,200);
assert.equal((await activitySnapshot()).events.find(e=>e.record_id===sale.id).detail,'Corrected note');
assert.equal((await post({action:'clearActivity',id:other.id,through:head})).status,400);
// Exercise permanent deletion through the same endpoint as the Finance row action.
const removeEntry=({id,version,createdAt})=>post({action:'deleteFinanceRecord',id,version,createdAt});
const createSale={action:'quickSale',idempotencyKey:crypto.randomUUID(),data:{
 customerName:'QA manual sale',service:'Laundry',amount:55000,currency:'VND',method:'Cash'
}};
const {id:saleId}=await (await post(createSale)).json();
const financeSale=await store.one(owner,saleId);
const saleHistory=()=>sql.prepare('SELECT event,detail,actor FROM events WHERE owner=? AND record_id=? ORDER BY rowid').all(owner,saleId);
assert.equal((await post(createSale)).status,200);
assert.equal(saleHistory().length,1);
assert.equal((await removeEntry({...financeSale,version:0})).status,400);
assert.equal((await removeEntry({...financeSale,createdAt:'stale'})).status,400);
assert.equal((await removeEntry(b)).status,400);
const supplier=store.insert(owner,'expenses',{category:'Operator cost',amount:50000,currency:'VND',date},'');
await supplier.statement.run();
assert.equal((await removeEntry(await store.one(owner,supplier.id))).status,400);
const foreignSale=store.insert('another-owner','transactions',createSale.data,'Paid');
await foreignSale.statement.run();
assert.equal((await removeEntry(await store.one('another-owner',foreignSale.id))).status,400);

// Neither half of the delete may commit if its paired operation fails.
sql.exec(`CREATE TEMP TRIGGER simulate_failure BEFORE DELETE ON records
 WHEN OLD.kind='transactions' BEGIN SELECT RAISE(ABORT,'simulated failure'); END;`);
assert.equal((await removeEntry(financeSale)).status,400);
assert.ok(await store.one(owner,saleId));
assert.equal(saleHistory().length,1);
sql.exec('DROP TRIGGER simulate_failure');
const ledger=async()=>finance.monthlyLedger(await all(),month,'VND');
assert.ok((await ledger()).some(r=>r.id===saleId));
assert.equal((await removeEntry(financeSale)).status,200);
assert.equal((await removeEntry(financeSale)).status,400);
assert.equal((await post(createSale)).status,200);
const snapshotAfterDelete=await activitySnapshot();
assert.ok(!snapshotAfterDelete.records.some(r=>r.id===saleId));
assert.ok(!(await ledger()).some(r=>r.id===saleId));
assert.deepEqual(saleHistory().map(e=>e.event),['manual_sale','finance_record_deleted']);
const deletedEvent=snapshotAfterDelete.events.find(e=>e.record_id===saleId&&e.event==='finance_record_deleted');
assert.equal(deletedEvent.actor,'QA');
assert.ok(deletedEvent.detail.includes('QA manual sale')&&deletedEvent.detail.includes('55000 VND'));

const adjustment=await addBooking('QA correction',100);
await pay(adjustment.id,100);
await pay(adjustment.id,60,'Refund');
const adjustments=(await all()).filter(r=>r.kind==='payments'&&r.data.bookingId===adjustment.id);
const receipt=adjustments.find(r=>r.data.type==='Payment'),refund=adjustments.find(r=>r.data.type==='Refund');
assert.equal((await removeEntry(receipt)).status,400);
assert.equal(domain.paymentSummary(adjustment,await all()).paid,40);
assert.equal((await removeEntry(refund)).status,200);
assert.equal(domain.paymentSummary(adjustment,await all()).paid,100);
assert.equal((await removeEntry(receipt)).status,200);
assert.equal(domain.paymentSummary(adjustment,await all()).balance,100);
const bookingEvents=(await activitySnapshot()).events.filter(e=>e.record_id===adjustment.id);
assert.equal(bookingEvents.filter(e=>e.event==='payment_recorded').length,2);
assert.equal(bookingEvents.filter(e=>e.event==='finance_record_deleted').length,2);
assert.ok(bookingEvents.some(e=>e.detail.includes(refund.id)&&e.detail.includes('Refund')));

const utilities={action:'monthlyExpenses',month,electricity:100,water:200};
assert.equal((await post(utilities)).status,200);
const waterId='utility-'+month+'-Water';
// Old tabs may hold a previous incarnation of this deterministic utility ID.
sql.prepare('UPDATE records SET created_at=? WHERE id=?').run('2026-01-01T00:00:00.000Z',waterId);
const water=await store.one(owner,waterId);
assert.ok(finance.expenseGate(await all(),month).ready);
assert.equal((await removeEntry(water)).status,200);
assert.deepEqual(finance.expenseGate(await all(),month).missing,['Water']);
assert.equal((await post(utilities)).status,200);
assert.equal((await removeEntry(water)).status,400);
assert.ok(finance.expenseGate(await all(),month).ready);

loggedIn=false;
assert.equal((await removeEntry(await store.one(owner,water.id))).status,401);
console.log('PASS: permanent Finance deletion, durable add/delete history, atomic rollback, stale/repeated requests, owner scope, booking balances and utility review.');
assert.equal((await getWorkspace()).status,401);assert.equal((await clearSale()).status,401);assert.equal((await post({action:'save',kind:'inquiries',data:{customerName:'Unauthorised'}})).status,401);
console.log('PASS: booking workflow, unpaid filters, cancellation and exact refunds, audit history, stale/repeat protection, report totals and authenticated access. Isolated DB; no live account changes.');

// Scheduled production path. Count actual SQL statements for an unchanged poll.
loggedIn=true;
env.HUB_ARCHIVE_ON_SCHEDULE='true';
const syncGet=(view,revision)=>api.GET(new Request('https://test.local/api/workspace?view='+view,{
 headers:revision?{'X-Workspace-Revision':revision}:{}
}));
const readSync=async()=>await (await syncGet('sync')).json();
const initial=await readSync();
assert.ok(initial.revision);
const statements=[];
const prepare=d1.prepare;
d1.prepare=text=>{statements.push(text);return prepare(text);};
for(const mode of ['sync','alerts']){
 const unchanged=await syncGet(mode,initial.revision);
 assert.equal(unchanged.status,204);
 assert.equal(await unchanged.text(),'');
}
d1.prepare=prepare;
assert.equal(statements.length,2);
for(const stmt of statements)assert.match(stmt,/^SELECT revision FROM workspace_sync WHERE owner=\?$/);
await store.event('separate','other','note','private').run();
assert.equal((await syncGet('sync',initial.revision)).status,204);
sql.exec('BEGIN');
await store.event(owner,'discard','note','rolled back').run();
sql.exec('ROLLBACK');
assert.equal((await syncGet('sync',initial.revision)).status,204);
const alert=store.insert(owner,'notifications',{name:'Test alert',privateDetail:'redacted'},'New');
await alert.statement.run();
const alerts=await (await syncGet('alerts',initial.revision)).json();
assert.ok(!alerts.records&&!alerts.events);
assert.deepEqual(alerts.alerts.find(a=>a.id===alert.id),{id:alert.id,status:'New',name:'Test alert'});
assert.notEqual(initial.revision,alerts.revision);
assert.equal((await syncGet('sync',initial.revision)).status,200);
sql.prepare("UPDATE records SET status='Read' WHERE id=?").run(alert.id);
const marked=await readSync();
assert.notEqual(marked.revision,alerts.revision);
sql.prepare("DELETE FROM records WHERE id=?").run(alert.id);
const noAlert=await readSync();
assert.notEqual(noAlert.revision,marked.revision);

const idForPage='qa-activity',sameTime='2099-01-01T00:00:00Z';
for(let i=0;i<121;i++)await store.event(owner,idForPage,'note','item '+i,owner,sameTime).run();
await store.event('separate',idForPage,'note','private','separate',sameTime).run();
await store.event(owner,idForPage,'note','backdated',owner,'2000-01-01T00:00:00Z').run();
const paged=await readSync();
assert.notEqual(noAlert.revision,paged.revision);
assert.equal(paged.events.length,50);
assert.equal(paged.events[0].detail,'item 120');
assert.ok(paged.next&&!paged.activityHeads);
const timelineView='history&record='+idForPage;
const firstPage=await (await syncGet(timelineView,paged.revision)).json();
const allPages=async(view,page)=>{
 const rows=[...page.events];
 while(page.next){
  assert.equal(page.events.length,50);
  page=await (await syncGet(view+'&before='+encodeURIComponent(page.next),paged.revision)).json();
  rows.push(...page.events);
 }
 return rows;
};
const timeline=await allPages(timelineView,firstPage);
assert.equal(timeline.length,122);
assert.equal(timeline.at(-1).id,firstPage.head);
assert.equal(timeline.at(-1).detail,'backdated');
const complete=await allPages('history',paged);
assert.deepEqual(complete.map(e=>e.id),sql.prepare('SELECT id FROM events WHERE owner=? ORDER BY at DESC,rowid DESC').all(owner).map(e=>e.id));
assert.deepEqual(complete.filter(e=>e.record_id===idForPage),timeline);
sql.prepare("UPDATE events SET detail='edited' WHERE id=?").run(firstPage.head);
const edited=await readSync();
assert.notEqual(edited.revision,paged.revision);
assert.equal((await syncGet(timelineView,paged.revision)).status,409);
sql.prepare('DELETE FROM events WHERE id=?').run(firstPage.head);
assert.equal((await syncGet('sync',edited.revision)).status,200);
loggedIn=false;
for(const mode of ['history','sync','alerts'])assert.equal((await syncGet(mode,edited.revision)).status,401);
console.log('PASS: one revision lookup per idle refresh, isolated alerts, rollback, scoped invalidation, stable pagination, full export, ordered clear boundary and stale cursors.');
