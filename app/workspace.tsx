'use client';
import {useLocale,LanguageSwitch} from './locale';
import {ActivityPages,fullHistory,type ActivityEvent} from './activity-pages';
import AccountPanel from './account-panel';
import TicketCard from './ticket-card';
import {serviceDetails} from '@/lib/service-details';
import MonthlyExpenses from './monthly-expenses';
import {expenseGate,isOperatingExpense} from '@/lib/finance';
import ControlCenter from './control-center';
import WhatsAppInbox from './whatsapp-inbox';
import {useState,useEffect,useRef,useCallback} from 'react';
import {Moon,Sun,LayoutDashboard,Users,MessageSquare,Inbox,BookOpen,Wallet,Upload,FileText,Settings,Plus,Search,ArrowUpRight,ArrowRight,ChevronRight,X,Check,Clock,Archive,RotateCcw,Copy,Download,PanelRightClose,PanelRightOpen,ShieldCheck,RefreshCw,LoaderCircle,MoreHorizontal,CheckCircle2,BriefcaseBusiness,CalendarDays,Receipt,FolderOpen,Trash2} from 'lucide-react';
import {workbook} from '@/lib/xlsx';
import {kinds,paymentSummary,safeUrl,csvCell,type RecordItem} from '@/lib/domain';
type Field=[string,string,string?,string[]?];
const nav=[['overview','Control Center',LayoutDashboard],['inbox','Inbox',Inbox],['inquiries','Inquiries',MessageSquare],['bookings','Booking Log',BookOpen],['customers','Customers',Users],['finance','Finance',Wallet],['expenses','Expenses',Receipt],['activity','Activity Log',Clock],['documents','Documents',FolderOpen],['settings','Settings',Settings]] as const;
const services=['Tour','Bus ticket','Train ticket','Laundry','SIM / eSIM','Other'];
const fields:Record<string,Field[]>={
customers:[['name','Customer name','required'],['phone','Phone / WhatsApp'],['email','Email','email'],['channel','Channel','select',['WhatsApp','Website','Walk-in','Other']],['chatUrl','Conversation link','url'],['notes','Notes','textarea']],
inquiries:[['customerName','Customer name','required'],['contactIdentifier','Contact phone / identifier'],['customerId','Saved customer (optional)','customers'],['service','Service','select',services],['tourName','Tour / service details'],['date','Requested date','date'],['travellers','Travellers','number'],['channel','Channel','select',['WhatsApp','Website','Walk-in','Other']],['quotation','Quotation / customer request','textarea'],['notes','Notes','textarea']],
bookings:[['customerName','Customer name','required'],['contactIdentifier','Contact phone / identifier'],['customerId','Saved customer (optional)','customers'],['service','Service','select',services],['tourName','Tour / service details'],['date','Travel / service date','date'],['travellers','Travellers','number'],['sellingPrice','Selling price','number'],['operatorName','Operator name (optional)'],['currency','Currency','select',['VND','USD']],['invoiceNo','The Hub receipt / invoice reference'],['notes','Pickup, drop-off & notes','textarea']],
requests:[['operatorName','Operator name','required'],['reference','Request / conversation reference'],['notes','Request details / evidence reference','textarea']],
payments:[['amount','Amount','number'],['method','Payment method','select',['','Cash','Online']],['type','Entry type','select',['Payment','Refund']],['date','Date','date'],['reference','Transaction reference']],
expenses:[['name','Expense description','required'],['amount','Amount','number'],['date','Date','date'],['method','Payment method','select',['Cash','Online']],['currency','Currency','select',['VND','USD']],['category','Category','select',['Shop','Gateway fee','Other']],['notes','Notes','textarea']],
};
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Ho_Chi_Minh'});
const amount=(n:number,c='VND')=>new Intl.NumberFormat('en-US',{style:'currency',currency:c,maximumFractionDigits:c==='VND'?0:2}).format(n||0);
const stamp=(s:string,locale='en-GB')=>new Date(s).toLocaleString(locale,{timeZone:'Asia/Ho_Chi_Minh',dateStyle:'medium',timeStyle:'short'});
export default function Workspace(){const {t,locale}=useLocale();
 const [records,setRecords]=useState<RecordItem[]>([]),[events,setEvents]=useState<ActivityEvent[]>([]),[user,setUser]=useState<any>(null),[page,setPage]=useState('overview'),[loading,setLoading]=useState(true),[error,setError]=useState(''),[toast,setToast]=useState(''),[search,setSearch]=useState(''),[archived,setArchived]=useState(false),[statusFilter,setStatusFilter]=useState(''),[selected,setSelected]=useState<string|null>(null),[right,setRight]=useState(false),[waConnected,setWaConnected]=useState(false),[modal,setModal]=useState<any>(null),[busy,setBusy]=useState(false),[month,setMonth]=useState(today().slice(0,7)),[currency,setCurrency]=useState('VND'),[stage,setStage]=useState<any>(null);
 const [dark,setDark]=useState(false),[waSelected,setWaSelected]=useState('');
 useEffect(()=>{let saved=null;try{saved=localStorage.getItem('hub-workspace-theme');}catch{}const enabled=saved?saved==='dark':window.matchMedia('(prefers-color-scheme: dark)').matches;setDark(enabled);document.documentElement.dataset.theme=enabled?'dark':'light';},[]);
 function toggleTheme(){const enabled=!dark;setDark(enabled);document.documentElement.dataset.theme=enabled?'dark':'light';try{localStorage.setItem('hub-workspace-theme',enabled?'dark':'light');}catch{}}
 const dialog=useRef<HTMLDialogElement>(null);const seenMessages=useRef<Set<string>|null>(null);
 const loadSequence=useRef(0),loadingWorkspace=useRef(false);
 const list=(kind:string)=>records.filter(r=>r.kind===kind);const found=(id:string)=>records.find(x=>x.id===id);const current=found(selected||'');const settings=list('settings')[0];const title=page==='account'?'My account':nav.find(x=>x[0]===page)?.[1]||page;
 const notify=(s:string)=>{setToast(s);setTimeout(()=>setToast(''),4500);};
 const [snapshot,setSnapshot]=useState({revision:'',next:null as string|null});
 const revision=useRef(''),alertsRevision=useRef('');
 const updates=useRef<BroadcastChannel|null>(null);
 const [exporting,setExporting]=useState(false);
 async function backup(){
  setExporting(true);
  try{
   const history=await fullHistory(snapshot.revision);
   download('the-hub-workspace-backup-'+today()+'.json',JSON.stringify({version:1,exportedAt:new Date().toISOString(),records,events:history},null,2),'application/json');
  }catch(e){notify(e instanceof Error?e.message:'Could not load activity.');void load();}
  finally{setExporting(false);}
 }
 const sync=useCallback(async function runSync(alertsOnly:boolean){
  const sequence=++loadSequence.current;
  loadingWorkspace.current=true;
  const previous=alertsOnly?alertsRevision.current:revision.current;
  try{
   const r=await fetch('/api/workspace?view='+(alertsOnly?'alerts':'sync'),{
    cache:'no-store',headers:previous?{'X-Workspace-Revision':previous}:{}
   });
   if(sequence!==loadSequence.current)return;
   if(r.status===401){window.dispatchEvent(new Event('hub-session-expired'));return;}
   if(r.status===204){if(!alertsOnly)setError('');return;}
   const d=await r.json() as {
    revision:string;next:string|null;records:RecordItem[];events:ActivityEvent[];user:unknown;
    alerts:{id:string;name:string;status:string}[];error?:string;integrations?:{whatsappConfigured:boolean};
   };
   if(sequence!==loadSequence.current)return;
   if(!r.ok)throw new Error(d.error);
   const incoming=alertsOnly?d.alerts:d.records.filter(r=>r.kind==='notifications').map(r=>({id:r.id,status:r.status,name:r.data.name}));
   if(seenMessages.current&&typeof Notification!=='undefined'&&Notification.permission==='granted'){
    for(const m of incoming)if(!seenMessages.current.has(m.id)&&m.status!=='Read'){
     try{new Notification('The Hub · '+m.name,{body:'New WhatsApp message. Open Workspace to view.',tag:m.id});}catch{}
    }
   }
   seenMessages.current=new Set(incoming.map(r=>r.id));
   alertsRevision.current=d.revision;
   // Background alerts must never acknowledge a snapshot the UI hasn't loaded.
   if(alertsOnly)return;
   revision.current=d.revision;
   setSnapshot({revision:d.revision,next:d.next});
   setRecords(d.records);setEvents(d.events);setUser(d.user);setWaConnected(!!d.integrations?.whatsappConfigured);setError('');
   // Share invalidations only. Each tab still authenticates its own reads.
   if(previous&&previous!==d.revision)updates.current?.postMessage('changed');
  }catch(e){
   if(sequence===loadSequence.current&&!alertsOnly)setError(e instanceof Error?e.message:'Could not load workspace.');
  }finally{
   if(sequence===loadSequence.current){
    loadingWorkspace.current=false;
    if(!alertsOnly)setLoading(false);
    else if(document.visibilityState==='visible')void runSync(false);
   }
  }
 },[]);
 const load=useCallback(()=>sync(false),[sync]);
 useEffect(()=>{
  const refresh=()=>{
   if(loadingWorkspace.current)return;
   if(document.visibilityState==='visible')void load();
   else if(typeof Notification!=='undefined'&&Notification.permission==='granted')void sync(true);
  };
  try{
   updates.current=new BroadcastChannel('hub-workspace-sync');
   updates.current.onmessage=refresh;
  }catch{}
  void load();
  const timer=setInterval(refresh,60000);
  document.addEventListener('visibilitychange',refresh);
  return()=>{
   ++loadSequence.current;loadingWorkspace.current=false;
   updates.current?.close();updates.current=null;
   clearInterval(timer);document.removeEventListener('visibilitychange',refresh);
  };
 },[load,sync]);
 useEffect(()=>{if(modal){dialog.current?.showModal();const close=()=>setModal(null);const node=dialog.current;node?.addEventListener('cancel',close);return ()=>node?.removeEventListener('cancel',close);}else dialog.current?.close();},[modal]);
 const go=(p:string)=>{setPage(p);setSearch('');setStatusFilter('');setSelected(null);};
 async function act(action:string,data:any={}){setBusy(true);try{const r=await fetch('/api/workspace',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...data})});const d:any=await r.json();if(!r.ok)throw new Error(d.error);await load();notify(action==='deleteFinanceRecord'?'Finance record deleted':'Saved to workspace');return d;}catch(e:any){notify(e.message);return null;}finally{setBusy(false);}}
 function edit(kind:string,r?:RecordItem,extra:any={}){const defaults:any={travellers:1,sellingPrice:0,service:'Tour',channel:'WhatsApp',currency:'VND',date:['inquiries','bookings'].includes(kind)?'':today(),method:kind==='expenses'?'Cash':'',type:'Payment'};const initial=Object.fromEntries((fields[kind]||[]).filter(([key])=>key in defaults).map(([key])=>[key,defaults[key]]));setModal({kind,record:r,data:{...initial,...r?.data,...(['inquiries','bookings','requests'].includes(kind)&&r?serviceDetails(r.data,records):{}),...extra},status:r?.status||'New'});}
 async function saveForm(e:React.FormEvent){e.preventDefault();const {refundOnly: _refundOnly,...data}=modal.data;for(const key of ['travellers','sellingPrice','amount'])if(key in data)data[key]=Number(data[key]);const d=await act('save',{kind:modal.kind,id:modal.record?.id,version:modal.record?.version,status:modal.status,data});if(d)setModal(null);}
 async function upload(file:File){setBusy(true);try{const form=new FormData();form.append('file',file);const r=await fetch('/api/files',{method:'POST',body:form});const d:any=await r.json();if(!r.ok)throw new Error(d.error);await load();notify('Document uploaded');return d.id;}catch(e:any){notify(e.message);}finally{setBusy(false);}}
 function summary(r:RecordItem){const details=serviceDetails(r.data,records);return ['THE HUB · BOOKING CONTEXT',`Customer: ${r.data.customerName||r.data.name||''}`,`Service: ${r.data.service||''}`,`Tour: ${details.tourName||'Not set'}`,`Date: ${r.data.date||'Not set'}`,`Travellers: ${r.data.travellers||''}`,`Operator: ${details.operatorName||'Not recorded'}`,`Selling price: ${r.data.sellingPrice??'Not set'} ${r.data.currency||''}`,`Status: ${r.status}`,`Customer request: ${r.data.quotation||''}`,`Notes: ${r.data.notes||''}`,'Tour details and supplier prices: attach the source files separately in ChatGPT.'].join('\n');}
 const copy=async(s:string)=>{try{await navigator.clipboard.writeText(s);notify('Copied. Paste into ChatGPT with the source PDF.');}catch{notify('Clipboard unavailable. Select the summary text to copy.');}};
 function download(name:string,text:string,type='text/plain'){const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 const shown=list(page).filter(r=>(page!=='bookings'||(statusFilter==='Cancelled'?r.status==='Cancelled':['Booked','Completed'].includes(r.status)))&&(page!=='inquiries'||!!r.archivedAt===archived)&&(!statusFilter||r.status===statusFilter)&&JSON.stringify(r.data).toLowerCase().includes(search.toLowerCase()));
 const monthPayments=[...list('payments'),...list('transactions')].filter(r=>r.data.date?.startsWith(month)&&r.data.currency===currency),monthExpenses=list('expenses').filter(isOperatingExpense).filter(r=>r.data.date?.startsWith(month)&&r.data.currency===currency);
 const received=monthPayments.filter(x=>x.data.type!=='Refund').reduce((s,r)=>s+Number(r.data.amount||0),0),refunds=monthPayments.filter(x=>x.data.type==='Refund').reduce((s,r)=>s+Number(r.data.amount||0),0),expenses=monthExpenses.reduce((s,r)=>s+Number(r.data.amount||0),0);
 const exportGate=expenseGate(records,month),closed=exportGate.ready;
 async function exportMonth(){if(!closed)return;try{const res=await fetch('/api/export?month='+month+'&currency='+currency);if(!res.ok){const d:any=await res.json();throw new Error(d.error);}const url=URL.createObjectURL(await res.blob()),a=document.createElement('a');a.href=url;a.download='the-hub-'+month+'-'+currency+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e:any){notify(e.message);}}
 function financeRow(record:RecordItem){
  const {id,version,createdAt,data}=record;
  const description=data.name||data.customerName||found(data.bookingId)?.data.customerName||id;
  const type=t(record.kind==='expenses'?'Expense':data.type||'Sale');
  const value=amount(data.amount,data.currency);
  const details=[description,type,value,t(data.method||''),data.date].filter(Boolean).join(' · ');
  return <tr key={id}>
   <td>{data.date}</td><td>{description}</td><td>{type}</td><td>{t(data.method||'')}</td><td>{value}</td>
   <td><button type="button" className="finance-delete" disabled={busy} aria-label={t('Delete')+' · '+details} onClick={()=>{
    if(window.confirm(t('Permanently delete this Finance record?')+'\n'+details+'\n'+t('This cannot be undone. The deletion will appear in Activity Log.'))){
     void act('deleteFinanceRecord',{id,version,createdAt});
    }
   }}><Trash2 size={15} aria-hidden="true"/>{t('Delete')}</button></td>
  </tr>;
 }
 function badge(status:string){return <span className={'badge '+(/Booked|Paid|Completed|Verified/.test(status)?'green':/Cancelled|Lost|No Slot/.test(status)?'red':'')}>{t(status||"Active")}</span>}
 const btn=(label:string,fn:()=>void,primary=false)=> <button disabled={busy} className={primary?'primary':''} onClick={fn}>{t(label)}</button>;
 function row(r:RecordItem){const d=r.data;return <tr key={r.id} onClick={()=>{setSelected(r.id);setRight(true);}} tabIndex={0} onKeyDown={e=>{if(e.key==='Enter'){setSelected(r.id);setRight(true);}}}><td><span className="row-title">{d.customerName||d.name||t("Record")}</span><small>{r.id.slice(0,8).toUpperCase()}</small></td><td>{t(page==='customers'?d.channel||'':page==='expenses'?d.category||'':d.service||'—')}</td><td>{page==='customers'?d.phone||d.email:d.date||'—'}</td><td>{page==='bookings'?<>{badge(r.status)}{r.status!=='Cancelled'&&<small>{t(paymentSummary(r,records).status)}</small>}</>:page==='expenses'?amount(d.amount,d.currency):badge(r.status)}</td><td><ChevronRight size={15}/></td></tr>}
 return <div className={'shell desk-shell '+(!right?'hide-right':'')}>
 <main><header className="topbar"><div className="desk-home"><button className="home-brand" aria-label={t("Back to Control Center")} onClick={()=>go('overview')}><span className="brandmark">H<span>•</span></span><b>The Hub <small>Workspace</small></b></button>{page!=='overview'&&<button className="back-to-desk" onClick={()=>go('overview')}>{t("← Control Center")}</button>}</div><div className="top-actions"><LanguageSwitch/><button className="avatar account-avatar" aria-label={t("My account")} title={t("My account")} onClick={()=>go('account')}>{(user?.name||'U').slice(0,2).toUpperCase()}</button><button aria-label={t("Sign out")} onClick={async()=>{await fetch('/api/auth',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'logout'})});window.dispatchEvent(new Event('hub-session-expired'));}}>{t("Sign out")}</button><details className="desk-tools"><summary>{t("More")} <MoreHorizontal size={16}/></summary><div className="tools-popover">{nav.filter(([id])=>!['overview','inbox'].includes(id)).map(([id,label,Icon])=><button key={id} aria-label={t(label)} onClick={e=>{go(id);e.currentTarget.closest('details')?.removeAttribute('open');}}><Icon size={15}/>{t(label)}</button>)}</div></details><button aria-label={t("Refresh workspace")} onClick={load}><RefreshCw size={15}/></button><button aria-label={t("Toggle context panel")} onClick={()=>setRight(!right)}>{right?<PanelRightClose size={17}/>:<PanelRightOpen size={17}/>}</button><button aria-label={dark?t("Switch to light mode"):t("Switch to dark mode")} title={dark?t("Light mode"):t("Dark mode")} onClick={toggleTheme}>{dark?<Sun size={18}/>:<Moon size={18}/>}</button></div></header>
 <div className="main-content"><div className="page-heading"><div><span className="eyebrow">{t("THE HUB / OPERATIONS")}</span><h1>{t(page==='overview'?'Control Center':title)}</h1></div><div className="heading-actions">{fields[page]&&<button className="primary" disabled={!!error||busy} onClick={()=>edit(page==='bookings'?'inquiries':page)}><Plus size={16}/>{t('New '+(page==='inquiries'?'inquiry':page==='bookings'?'booking':page==='expenses'?'expense':'customer'))}</button>}</div></div>
 {error&&<div role="alert" className="error-box">{t(error)}<button onClick={load}>{t("Try again")}</button></div>}
 {loading?<div className="empty"><LoaderCircle className="spin"/>{t("Loading your workspace…")}</div>:<>
 {page==='overview'&&<ControlCenter records={records} events={events} busy={busy||!!error} connected={waConnected} open={r=>{setSelected(r.id);setRight(true);}} edit={edit} go={go} act={act} copy={copy} openWhatsApp={id=>{setWaSelected(id||'');go('inbox');}} refresh={load}/>}
 {['inquiries','bookings','customers','expenses'].includes(page)&&<><div className="list-toolbar"><label className="search"><Search size={16}/><input aria-label={t("Search records")} placeholder={t("Search by name, service or details…")} value={search} onChange={e=>setSearch(e.target.value)}/></label>{page==='inquiries'&&<div className="tabs"><button className={!archived?'selected':''} onClick={()=>setArchived(false)}>{t("Active")}</button><button className={archived?'selected':''} onClick={()=>setArchived(true)}><Archive size={14}/>{t("Archived")}</button></div>}{['inquiries','bookings'].includes(page)&&<select aria-label={t("Filter by status")} value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="">{t(page==='bookings'?"Booked & completed":"All statuses")}</option>{[...new Set(list(page).filter(r=>page!=='bookings'||['Booked','Completed','Cancelled'].includes(r.status)).map(r=>r.status))].map(s=><option key={s} value={s}>{t(s)}</option>)}</select>}</div><div className="panel table-panel"><div className="panel-head"><h3>{shown.length} {t(page)}</h3>{page==='inquiries'&&<small>{t("48h inactivity · soft archive")}</small>}</div>{shown.length?<div className="table-scroll"><table><thead><tr><th>{page==='expenses'?t("EXPENSE"):t("CUSTOMER")}</th><th>{page==='customers'?t("CHANNEL"):page==='expenses'?t("CATEGORY"):t("SERVICE")}</th><th>{page==='customers'?t("CONTACT"):t("DATE")}</th><th>{page==='expenses'?t("AMOUNT"):t("STATUS")}</th><th/></tr></thead><tbody>{shown.map(row)}</tbody></table></div>:<div className="empty"><Search size={28}/><b>{search?t("No matching records."):t("A fresh page for your next step.")}</b><p>{search?t("Try another name or destination."):t("Add your first record to get started.")}</p></div>}</div></>}
 {page==='inbox'&&<WhatsAppInbox initialId={waSelected} openInquiry={id=>{setSelected(id);setRight(true);load();}} onChange={load}/>}{false&&<><div className="info-strip"><MessageSquare size={17}/><span>{t("Open conversations in WhatsApp or Zalo. Automatic message notifications are not connected yet.")}</span></div><div className="panel contact-list">{list('customers').map(r=><div className="contact-row" key={r.id}><span className="contact-avatar">{r.data.name?.slice(0,1)}</span><div><b>{r.data.name}</b><small>{r.data.channel} · {r.data.phone||r.data.email||t("No contact saved")}</small></div>{safeUrl(r.data.chatUrl||'')?<a className="button" href={safeUrl(r.data.chatUrl)} target="_blank" rel="noopener noreferrer">{t("Open chat")} <ArrowUpRight size={14}/></a>:<button onClick={()=>edit('customers',r)}>{t("Add chat link")}</button>}</div>)}{!list('customers').length&&<div className="empty"><Inbox size={28}/><b>{t("Bring your contacts together.")}</b><button onClick={()=>edit('customers')}>{t("Add customer")}</button></div>}</div></>}
 {page==='finance'&&<><div className="list-toolbar"><input type="month" aria-label={t("Finance month")} value={month} onChange={e=>setMonth(e.target.value)}/><select aria-label={t("Finance currency")} value={currency} onChange={e=>setCurrency(e.target.value)}><option>VND</option><option>USD</option></select><button onClick={()=>go('expenses')}><Receipt size={15}/>{t("Manage expenses")}</button><button className={'finance-export '+(closed?'primary':'export-blocked')} disabled={!closed} onClick={()=>exportMonth()}><Download size={15}/>{t("Export Excel")}</button></div><div className="stats finance-stats">{[['Payments received',received],['Refunds',refunds],['Expenses',expenses],['Net cash flow',received-refunds-expenses]].map(([label,n])=><div className="stat" key={String(label)}><span>{t(label)}</span><strong>{amount(Number(n),currency)}</strong></div>)}</div><div className={'info-strip '+(closed?'success':'missing-text')}>{closed?t("Monthly expenses submitted. Export ready."):t("Export missing: ")+exportGate.missing.map(t).join(', ')}</div><section className="panel"><div className="panel-head"><h3>{t("Payment & expense ledger")}</h3><small>{month} · {currency}</small></div><div className="table-scroll"><table><thead><tr><th>{t("DATE")}</th><th>{t("DESCRIPTION")}</th><th>{t("TYPE")}</th><th>{t("METHOD")}</th><th>{t("AMOUNT")}</th><th>{t("Action")}</th></tr></thead><tbody>{[...monthPayments,...monthExpenses].sort((a,b)=>b.data.date.localeCompare(a.data.date)).map(financeRow)}</tbody></table>{!monthPayments.length&&!monthExpenses.length&&<div className="empty">{t("No entries for this month.")}</div>}</div></section><p className="footnote">{t("Workspace sales, payments and operating expenses only. Supplier costs are handled separately.")}</p></>}
 {page==='account'&&<AccountPanel/>}{page==='expenses'&&<><label className="expense-month field">{t("Expense month")}<input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label><MonthlyExpenses key={month} records={records} month={month} act={act} busy={busy}/></>}{page==='activity'&&<section className="panel activity-feed"><div className="list-toolbar"><input aria-label={t("Search activity")} placeholder={t("Name, record ID, event, date…")} value={search} onChange={e=>setSearch(e.target.value)}/></div><ActivityPages key={snapshot.revision} revision={snapshot.revision} first={{events,next:snapshot.next}} searching={!!search} refresh={load}>{items=>items.filter(e=>JSON.stringify([e,found(e.record_id)?.data]).toLowerCase().includes(search.toLowerCase())).map(e=>{
  const record=found(e.record_id),deleted=e.event==='finance_record_deleted';
  const content=<><b>{record?.data.customerName||record?.data.name||e.record_id}</b><span>{t(deleted?'Finance record deleted':e.event)} · {e.detail}{deleted&&' · '+e.actor}</span><time>{stamp(e.at,locale)}</time></>;
  return record
   ?<button className="activity-row" key={e.id} onClick={()=>{setSelected(record.id);setRight(true);}}>{content}</button>
   :<div className="activity-row" key={e.id}>{content}</div>;
 })}</ActivityPages></section>}{page==='documents'&&<><label className="upload-zone"><Upload size={27}/><b>{t("Keep your source documents close.")}</b><span>{t("PDF, CSV, XLSX and images · maximum 15 MB")}</span><input aria-label={t("Upload document")} type="file" accept=".pdf,.csv,.xlsx,.png,.jpg,.jpeg,.webp" disabled={busy} onChange={e=>{if(e.target.files?.[0])upload(e.target.files[0]);}}/></label><div className="document-grid">{list('documents').map(r=><div className="panel document-card" key={r.id}><FileText size={28}/><b>{r.data.name}</b><small>{(r.data.size/1024).toFixed(0)}{t("KB ·")} {stamp(r.createdAt,locale)}</small><a href={'/api/files/'+r.id}>{t("Download source")} <Download size={14}/></a></div>)}</div></>}
 {page==='settings'&&<div className="settings-grid"><section className="panel"><h3>{t("Workspace & access")}</h3><dl><dt>{t("Signed in as")}</dt><dd>{user?.email||t("Not signed in")}</dd><dt>{t("Record storage")}</dt><dd>{t("Cloudflare D1 (server)")}</dd><dt>{t("Document storage")}</dt><dd>{t("Private R2 downloads")}</dd><dt>{t("Inquiry inactivity")}</dt><dd>{t("48 hours · recoverable archive")}</dd><dt>{t("Archive execution")}</dt><dd>{t("On workspace refresh / access. Background cron must be enabled when deploying to your own account.")}</dd></dl></section><section className="panel"><h3>{t("Backups & integrations")}</h3><p>{t("Export a portable JSON copy of CRM records and activity log. WhatsApp message tables and file binaries require separate D1/R2 backups.")}</p><button disabled={exporting} onClick={backup}>{exporting&&t("Loading…")}<Download size={15}/>{t("Download backup")}</button><dl><dt>WhatsApp</dt><dd>{waConnected?t("Webhook configured · confirm delivery with a test message"):t("Not connected · official Coexistence onboarding required")}{t(". Chat updates through an event stream, with a 15-second fallback refresh while open.")}</dd><dt>{t("Desktop alerts")}</dt><dd><button onClick={async()=>{if(typeof Notification==='undefined'){notify('Browser notifications are not supported here.');return;}const p=await Notification.requestPermission();notify(p==='granted'?'Desktop alerts enabled while Workspace is open.':'Permission not granted. Inbox still updates while open.');}}>{t("Enable desktop alerts")}</button>{t("Browser permission required. Closing Workspace stops polling alerts; no background push service is configured.")}</dd><dt>Zalo</dt><dd>{t("Personal account · external links")}</dd><dt>{t("AI")}</dt><dd>{t("Use ChatGPT alongside this workspace")}</dd></dl><button onClick={()=>go('account')}>{t("My account / change password")}</button></section></div>}
 </>}
 </div></main>
 {right&&<aside className="context-panel"><div className="context-heading"><span className="context-icon"><BriefcaseBusiness size={17}/></span><h2>{current?t("Record details"):t("Your working context")}</h2><button aria-label={t("Close context panel")} onClick={()=>setRight(false)}><X size={16}/></button></div>{current?<><span className="eyebrow">{current.kind.toUpperCase()} / {current.id.slice(0,8)}</span><h3 className="record-title">{current.data.customerName||current.data.name||t("Operator request")}</h3>{badge(current.status)}{current.kind==='inquiries'&&!current.archivedAt&&current.status!=='Converted'&&<TicketCard key={current.id+current.version} r={current} records={records} act={act} busy={busy}/>}<div className="detail-values">{Object.entries({...current.data,...serviceDetails(current.data,records)}).filter(([k,v])=>v!==''&&v!==null&&!['key','rawRows','tourId','operatorId','selectedOperatorId','operatorCost','agentPrice','refundReview'].includes(k)).map(([k,v])=><div key={k}><small>{t(k.replace(/([A-Z])/g,' $1'))}</small><p>{k.endsWith('Id')?(found(String(v))?.data.name||found(String(v))?.data.customerName||String(v)):String(v)}</p></div>)}</div><div className="record-actions">{fields[current.kind]&&!current.archivedAt&&current.status!=='Converted'&&!(current.kind==='bookings'&&current.status==='Cancelled')&&!['payments','requests'].includes(current.kind)&&btn('Edit details',()=>edit(current.kind,current))}
 {current.kind==='notifications'&&current.data.inquiryId&&btn('Open linked inquiry',()=>setSelected(current.data.inquiryId))}{current.kind==='inquiries'&&<>{current.archivedAt?btn('Restore inquiry',()=>act('restore',{id:current.id}),true):current.status!=='Converted'&&<>{btn('Archive inquiry',()=>act('archive',{id:current.id}))}</>}</>}
 {current.kind==='bookings'&&(()=>{
 const {paid,balance,status}=paymentSummary(current,records),cancelled=current.status==='Cancelled',canCollect=['Booked','Completed'].includes(current.status);
 return <>
 {!cancelled&&current.status!=='Completed'&&btn('Add operator request',()=>edit('requests',undefined,{bookingId:current.id}))}
 {canCollect?btn('Record payment / refund',()=>edit('payments',undefined,{bookingId:current.id,amount:balance||''}),true):!cancelled&&<small>{t("Confirm BOOKED before recording payment.")}</small>}
 {cancelled&&paid>0&&<><div className="info-strip">{t("Refund review required: payment was collected before cancellation.")}</div>{btn('Record refund',()=>edit('payments',undefined,{bookingId:current.id,amount:paid,type:'Refund',refundOnly:true}),true)}</>}
 <div className="payment-summary">{!cancelled&&<small>{t(status)}</small>}<b>{amount(paid,current.data.currency)} {t(cancelled?"still held":"paid")}</b>{!cancelled&&<span>{amount(balance,current.data.currency)} {t("outstanding")}</span>}</div>
 {current.status==='Booked'&&btn('Completed',()=>act('bookingStatus',{id:current.id,status:'Completed'}))}
 {!cancelled&&btn('Cancel booking',()=>setModal({cancellation:current,paid,method:''}))}
 </>;
 })()}
 {current.kind==='requests'&&current.status==='Pending'&&<>{btn('BOOKED',()=>setModal({outcome:current.id,reference:''}),true)}{btn('NO SLOT',()=>act('outcome',{id:current.id,status:'No Slot'}))}{btn('Cancel operator request',()=>act('outcome',{id:current.id,status:'Cancelled'}))}</>}
 {['inquiries','bookings'].includes(current.kind)&&btn('Copy operator message',()=>copy('Chào bạn, mình muốn kiểm tra '+(serviceDetails(current.data,records).tourName||current.data.service||'tour')+' ngày '+(current.data.date||'[ngày đi]')+' cho '+(current.data.travellers||'[số khách]')+' khách. Bên mình còn slot không nhé?'))}{current.data.documentId&&<a href={'/api/files/'+current.data.documentId}>{t("Open source document")} <Download size={14}/></a>}<div className="record-context-actions">
  {btn('Copy context for ChatGPT',()=>copy(summary(current)))}

 </div>
 </div>{current.kind==='bookings'&&<><h4>{t("Operator requests")}</h4>{list('requests').filter(r=>r.data.bookingId===current.id).map(r=><button className="linked-record" key={r.id} onClick={()=>setSelected(r.id)}>{serviceDetails(r.data,records).operatorName||t("Supplier request")} {badge(r.status)}<ChevronRight size={14}/></button>)}</>}
 <h4>{t("Activity timeline")}</h4><ActivityPages key={JSON.stringify([snapshot.revision,current.id])} revision={snapshot.revision} record={current.id} refresh={load}>{(items,head)=><>
  <button type="button" disabled={busy||!head} onClick={()=>{
   if(window.confirm(t('Clear all activity for this record?')+'\n'+(current.data.customerName||current.data.name||current.id))){
    void act('clearActivity',{id:current.id,through:head});
   }
  }}><Trash2 size={15} aria-hidden="true"/>{t('Clear activity')}</button>
 {!head&&<p>{t("No activity yet.")}</p>}<div className="timeline">{items.map(e=><div key={e.id}><i/><b>{t(e.event==='finance_record_deleted'?'Finance record deleted':e.event)}</b><p>{e.detail}</p><small>{stamp(e.at,locale)}</small></div>)}</div></>}</ActivityPages>{!current.archivedAt&&current.status!=='Converted'&&<form onSubmit={async e=>{e.preventDefault();const f=e.currentTarget;const note=new FormData(f).get('note');if(await act('note',{id:current.id,note}))f.reset();}}><label className="field">{t("Record meaningful activity")}<textarea name="note" required placeholder={t("Operator reply, quotation, follow-up…")}/></label><button disabled={busy} type="submit">{t("Save note")}</button></form>}</>:<><div className="context-note"><span className="badge green">{t("CHATGPT WORKFLOW")}</span><h3>{t("A helpful second pair of eyes.")}</h3><p>{t("Select an inquiry or booking, copy its context into ChatGPT and attach your tour files there.")}</p><div className="context-steps"><span>01</span>{t("Select a record")}<br/><span>02</span>{t("Copy the summary")}<br/><span>03</span>{t("Attach the right source")}</div></div><div className="context-shortcuts"><h4>{t("Continue the conversation")}</h4><a href="https://web.whatsapp.com/" target="_blank" rel="noopener noreferrer"><MessageSquare size={17}/>{t("WhatsApp Web")} <ArrowUpRight size={14}/></a><a href="https://chat.zalo.me/" target="_blank" rel="noopener noreferrer"><MessageSquare size={17}/>{t("Zalo Web")} <ArrowUpRight size={14}/></a></div><div className="context-tip"><BookOpen size={20}/><b>{t("Source first. Availability second.")}</b><p>{t("Agent prices come from your operator files. Slots are confirmed by the operator.")}</p></div></>}</aside>}
 <dialog ref={dialog} className="record-dialog" onClick={e=>{if(e.target===dialog.current)setModal(null);}}>{modal&&<><div className="dialog-title"><div><span className="eyebrow">THE HUB WORKSPACE</span><h2>{t(modal.cancellation?'Cancel booking':modal.outcome?'Confirm operator booking':(modal.record?'Edit ':'New ')+(modal.kind==='inquiries'?'inquiry':modal.kind.slice(0,-1)))}</h2></div><button aria-label={t("Close form")} onClick={()=>setModal(null)}><X size={20}/></button></div>{modal.cancellation?<form className="cancel-booking-form" onSubmit={async e=>{
 e.preventDefault();const outcome=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');if(!outcome||busy||(outcome==='refund'&&!modal.method))return;const refund=outcome==='refund';
 const result=await act('bookingStatus',{id:modal.cancellation.id,version:modal.cancellation.version,status:'Cancelled',expectedPaid:modal.paid,...(refund?{refundMethod:modal.method}:{})});
 if(result)setModal(null);
 }}>
 <p><b>{modal.cancellation.data.customerName}</b></p>
 <p>{t("This booking will leave the active Booking Log. You can still find it under Cancelled.")}</p>
 {modal.paid>0&&<>
 <p>{t("Amount still held:")} <b>{amount(modal.paid,modal.cancellation.data.currency)}</b></p>
 <p>{t("Choose a method and confirm only if you have already returned this money to the customer. Otherwise, cancel now and record the refund later.")}</p>
 <label className="field">{t("Refund method")}<select value={modal.method} onChange={e=>setModal({...modal,method:e.target.value})}><option value="">{t("Select…")}</option><option value="Cash">{t("Cash")}</option><option value="Online">{t("Online")}</option></select></label>
 </>}
 <div className="dialog-footer"><button type="button" onClick={()=>setModal(null)}>{t("Keep booking")}</button><button type="submit" disabled={busy} className="expense-warning" value="cancel">{t(modal.paid>0?"Cancel without refund":"Confirm cancellation")}</button>{modal.paid>0&&<button type="submit" disabled={busy||!modal.method} className="primary" value="refund">{t("Already refunded · cancel booking")}</button>}</div>
 </form>:modal.outcome?<form onSubmit={async e=>{e.preventDefault();if(await act('outcome',{id:modal.outcome,status:'Booked',reference:modal.reference}))setModal(null);}}><p>{t("Record the operator’s confirmation. Availability or payment alone is not a confirmed booking.")}</p><label className="field">{t("Operator confirmation / reference")}<input required value={modal.reference} onChange={e=>setModal({...modal,reference:e.target.value})}/></label><button disabled={busy} className="primary">{t("Confirm BOOKED")}</button></form>:<form onSubmit={saveForm}><div className="form-grid">{(fields[modal.kind]||[]).map(([key,label,type,options])=><label className={'field '+(type==='textarea'?'full':'')} key={key}>{t(label)}{type==='select'||kinds.includes(type as any)?<select required={key==='bookingId'} value={modal.data[key]??(options?.[0]||'')} onChange={e=>setModal({...modal,data:{...modal.data,[key]:e.target.value}})}><option value="">{t("Select…")}</option>{options?options.filter(v=>v&&(!modal.data.refundOnly||key!=='type'||v==='Refund')).map(v=><option key={v} value={v}>{t(v)}</option>):list(type!).map(r=><option key={r.id} value={r.id}>{r.data.name||r.data.customerName||r.id.slice(0,8)}</option>)}</select>:type==='textarea'?<textarea value={modal.data[key]||''} onChange={e=>setModal({...modal,data:{...modal.data,[key]:e.target.value}})}/>:<input required={type==='required'||['amount'].includes(key)} type={['date','number','email','url'].includes(type||'')?type:'text'} min={type==='number'?key==='travellers'?1:0:undefined} step={type==='number'?'any':undefined} value={modal.data[key]??''} onChange={e=>setModal({...modal,data:{...modal.data,[key]:e.target.value}})}/>}</label>)}{modal.kind==='inquiries'&&<label className="field">{t("Status")}<select value={modal.status} onChange={e=>setModal({...modal,status:e.target.value})}>{['New','Quoted','Following Up','Waiting Customer','Waiting Operator','Ready to Book','Lost','Cancelled'].map(s=><option key={s} value={s}>{t(s)}</option>)}</select></label>}</div><div className="dialog-footer"><button type="button" onClick={()=>setModal(null)}>{t("Cancel")}</button><button disabled={busy||(modal.kind==='payments'&&!modal.data.method)} className="primary" type="submit">{busy?t("Saving…"):modal.kind==='payments'?t(modal.data.type==='Refund'?"Record refund":"Mark as paid"):t("Save record")} <Check size={15}/></button></div></form>}</>}</dialog>
 {toast&&<div role="status" className="toast">{t(toast)}</div>}
 </div>
}
