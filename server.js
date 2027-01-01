/* Cinza Final — servidor multiplayer (sem dependências: só Node 18+).
   - Serve o jogo (index.html) e aceita WebSocket em /ws.
   - Salas (grupos), presença, eventos, limite de jogadores, reconexão com tolerância, ping.
   - Servidor intermediário com validações (taxa, tamanho, teletransporte, destino de sinalização).
   Salvamento em disco: estado das salas (portas, baús, janelas, mortes, carros) e o estado de sobrevivência de cada jogador (DATA_DIR, padrão ./data).
   Variáveis de ambiente: PORT (3000), MAX_PLAYERS (10), DATA_DIR, ICE_JSON (lista iceServers do WebRTC, com TURN opcional). */
'use strict';
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=+process.env.PORT||3000,MAX_PLAYERS=Math.max(2,Math.min(32,+process.env.MAX_PLAYERS||10));
const GRACE_MS=15000,MAX_FRAME=8192,MAX_CONN=600;
let ICE=[{urls:'stun:stun.l.google.com:19302'},{urls:'stun:stun1.l.google.com:19302'}];
try{if(process.env.ICE_JSON)ICE=JSON.parse(process.env.ICE_JSON)}catch(e){console.error('ICE_JSON inválido, usando STUN padrão')}
const TOPICS=new Set(['chat','sig','g']);
/* eventos 'g' que o servidor guarda por sala e reenvia a quem entra depois (estado persistente do mundo) */
const KV=new Set(['door','op','zk','vp','wn','fk']);
const KV_MAX=8000;
const GUID='258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/* ---------- HTTP ---------- */
const INDEX=path.join(__dirname,'index.html');
const server=http.createServer((req,res)=>{
  const u=req.url.split('?')[0];
  if(u==='/healthz'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,conns:conns.size,rooms:groups.size}));return}
  if(u==='/'||u==='/index.html'){
    fs.readFile(INDEX,(e,b)=>{if(e){res.writeHead(500);res.end('index.html ausente');return}
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache'});res.end(b)});return}
  res.writeHead(404);res.end('nao encontrado');
});

/* ---------- estado ---------- */
const sessions=new Map(); // id -> {id,ws,groups:Set,timer}
const groups=new Map();   // nome -> {name,peers:Map(id->presence)}
const conns=new Set();
const rid=()=>crypto.randomBytes(8).toString('hex');
/* ---- salvamento em disco (salas e jogadores) ---- */
const DATA_DIR=process.env.DATA_DIR||path.join(__dirname,'data'),STATE_FILE=path.join(DATA_DIR,'state.json');
const saved=new Map(),players=new Map(),tries=new Map();let dirty=false;
try{const j=JSON.parse(fs.readFileSync(STATE_FILE,'utf8'));for(const [k,v] of j.rooms||[])saved.set(k,v);for(const [k,v] of j.players||[])players.set(k,v);console.log('Estado carregado: '+saved.size+' salas, '+players.size+' jogadores')}catch(e){}
function keepRoom(g){if(g.name!=='lobby'&&g.kv.size){saved.set(g.name,{t:Date.now(),kv:[...g.kv]});dirty=true}}
function flush(){
  for(const g of groups.values())if(g.kv&&g.kv.size)keepRoom(g);
  if(!dirty)return;dirty=false;
  try{
    const now=Date.now();for(const [k,v] of saved)if(now-v.t>7*864e5)saved.delete(k);for(const [k,v] of players)if(now-v.t>60*864e5)players.delete(k);
    while(saved.size>400)saved.delete(saved.keys().next().value);while(players.size>5000)players.delete(players.keys().next().value);
    fs.mkdirSync(DATA_DIR,{recursive:true});const tmp=STATE_FILE+'.tmp';fs.writeFileSync(tmp,JSON.stringify({rooms:[...saved],players:[...players]}));fs.renameSync(tmp,STATE_FILE);
  }catch(e){console.error('Não consegui salvar:',e.message)}
}
setInterval(flush,20000);
for(const sg of ['SIGTERM','SIGINT'])process.on(sg,()=>{dirty=true;flush();process.exit(0)});
/* ---- validação das mensagens de jogo (anti-trapaça básica: o servidor não simula, mas recusa o que é impossível) ---- */
const posOf=(g,id)=>{const pr=g.peers.get(id);return pr&&Array.isArray(pr.p)?pr.p:null};
const dd=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const isInt=(n,lo,hi)=>typeof n==='number'&&isFinite(n)&&n>=lo&&n<=hi;
function rate(s,key,max){const now=Date.now();s.rl=s.rl||{};const r=s.rl[key]||(s.rl[key]={t:now,n:0});if(now-r.t>1000){r.t=now;r.n=0}return ++r.n<=max}
function validGame(s,g,d){
  const me=posOf(g,s.id);
  switch(d.k){
    case 'hu':{ // dano em outro jogador
      if(typeof d.to!=='string'||d.to===s.id||!g.peers.has(d.to)||!isInt(d.d,1,60)||!rate(s,'hu',8))return false;
      const tp=posOf(g,d.to);if(tp&&isInt(d.fx,-1e7,1e7)&&isInt(d.fy,-1e7,1e7)&&dd([d.fx,d.fy],tp)>260)return false;return true}
    case 'zh':return isInt(d.d,0,3000)&&rate(s,'zh',25);
    case 'zk2':return rate(s,'zk2',12);
    case 'rev':{if(typeof d.to!=='string'||!g.peers.has(d.to)||!rate(s,'rev',3))return false;const tp=posOf(g,d.to),t=g.peers.get(d.to);if(!t||!t.dn)return false;return !(me&&tp&&dd(me,tp)>170)}
    case 'cy':{if(typeof d.to!=='string'||!g.peers.has(d.to)||!rate(s,'cy',4))return false;const tp=posOf(g,d.to);return !(me&&tp&&dd(me,tp)>170)}
    case 'vs':return isInt(d.s,-700,700)&&rate(s,'vs',16);
    case 'wn':return isInt(d.s,0,3)&&isInt(d.h,0,6)&&rate(s,'wn',6);
    case 'door':return rate(s,'door',8);
    case 'fk':case 'op':case 'pk':return rate(s,d.k,10);
    default:return true;
  }
}
const grp=n=>{let g=groups.get(n);if(!g){g={name:n,peers:new Map(),kv:new Map()};if(/^r\d{6}$/.test(n)&&saved.has(n))g.kv=new Map(saved.get(n).kv);groups.set(n,g)}return g};
const isGame=n=>/^r\d{6}$/.test(n);

/* ---------- WebSocket mínimo (RFC 6455) ---------- */
function frame(op,payload){
  const len=payload.length;let h;
  if(len<126){h=Buffer.alloc(2);h[1]=len}else if(len<65536){h=Buffer.alloc(4);h[1]=126;h.writeUInt16BE(len,2)}else{h=Buffer.alloc(10);h[1]=127;h.writeBigUInt64BE(BigInt(len),2)}
  h[0]=0x80|op;return Buffer.concat([h,payload]);
}
function sendRaw(ws,buf){if(ws&&!ws.dead&&ws.socket.writable)try{ws.socket.write(buf)}catch(e){}}
function send(s,obj){if(s&&s.ws)sendRaw(s.ws,frame(1,Buffer.from(JSON.stringify(obj))))}
function closeWs(ws,code){if(ws.dead)return;try{const b=Buffer.alloc(2);b.writeUInt16BE(code||1000);ws.socket.write(frame(8,b))}catch(e){}try{ws.socket.end()}catch(e){}}

server.on('upgrade',(req,socket)=>{
  if(req.url.split('?')[0]!=='/ws'||(req.headers.upgrade||'').toLowerCase()!=='websocket'||!req.headers['sec-websocket-key']){socket.destroy();return}
  if(conns.size>=MAX_CONN){socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');socket.destroy();return}
  const accept=crypto.createHash('sha1').update(req.headers['sec-websocket-key']+GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  socket.setNoDelay(true);socket.setTimeout(0);
  const ws={socket,dead:false,buf:Buffer.alloc(0),frag:null,sess:null,rate:{t:0,n:0,pt:0,pn:0},lastPong:Date.now()};
  conns.add(ws);
  socket.on('data',d=>{
    ws.buf=Buffer.concat([ws.buf,d]);
    if(ws.buf.length>MAX_FRAME*4){closeWs(ws,1009);return}
    parse(ws);
  });
  const end=()=>{if(ws.dead)return;ws.dead=true;conns.delete(ws);onClose(ws)};
  socket.on('close',end);socket.on('error',end);socket.on('end',end);
});
function parse(ws){
  for(;;){
    const b=ws.buf;if(b.length<2)return;
    const fin=(b[0]&0x80)!==0,op=b[0]&0x0f,masked=(b[1]&0x80)!==0;let len=b[1]&0x7f,off=2;
    if(!masked){closeWs(ws,1002);return}
    if(len===126){if(b.length<4)return;len=b.readUInt16BE(2);off=4}
    else if(len===127){if(b.length<10)return;const big=b.readBigUInt64BE(2);if(big>BigInt(MAX_FRAME)){closeWs(ws,1009);return}len=Number(big);off=10}
    if(len>MAX_FRAME){closeWs(ws,1009);return}
    if(b.length<off+4+len)return;
    const mask=b.slice(off,off+4),data=Buffer.from(b.slice(off+4,off+4+len));
    for(let i=0;i<len;i++)data[i]^=mask[i&3];
    ws.buf=b.slice(off+4+len);
    if(op===8){closeWs(ws,1000);return}
    if(op===9){sendRaw(ws,frame(10,data));continue}
    if(op===10){ws.lastPong=Date.now();continue}
    if(op===0||op===1){
      if(op===1)ws.frag=[data];else if(ws.frag)ws.frag.push(data);else continue;
      if(ws.frag.reduce((a,x)=>a+x.length,0)>MAX_FRAME){closeWs(ws,1009);return}
      if(fin){const txt=Buffer.concat(ws.frag).toString('utf8');ws.frag=null;onMsg(ws,txt)}
    }
  }
}

/* ---------- protocolo ---------- */
function allow(ws,kind){ // limites de taxa por conexão
  const now=Date.now(),r=ws.rate;
  if(kind==='pres'){if(now-r.pt>1000){r.pt=now;r.pn=0}return ++r.pn<=20}
  if(now-r.t>1000){r.t=now;r.n=0}return ++r.n<=140;
}
function bcast(g,exceptId,obj){
  const s=JSON.stringify(obj),buf=frame(1,Buffer.from(s));
  for(const id of g.peers.keys()){if(id===exceptId)continue;const ss=sessions.get(id);if(ss&&ss.ws)sendRaw(ss.ws,buf)}
}
const pub=pr=>{const o={};for(const k in pr)if(k[0]!=='_')o[k]=pr[k];return o};
function snapshot(g){const list=[];for(const [peer,pr] of g.peers)list.push({peer,presence:pub(pr)});return list}
function joinGroup(s,name){
  const g=grp(name);
  if(!g.peers.has(s.id)){
    if(isGame(name)&&g.peers.size>=MAX_PLAYERS){send(s,{t:'err',g:name,code:'full'});if(!g.peers.size)groups.delete(name);return false}
    g.peers.set(s.id,{});s.groups.add(name);
  }
  send(s,{t:'peers',g:name,list:snapshot(g)});
  if(g.kv.size){let batch=[],sz=0;for(const v of g.kv.values()){const j=JSON.stringify(v);if(sz+j.length>6500){send(s,{t:'replay',g:name,list:batch});batch=[];sz=0}batch.push(v);sz+=j.length+1}if(batch.length)send(s,{t:'replay',g:name,list:batch})}
  bcast(g,s.id,{t:'pp',g:name,peer:s.id,patch:pub(g.peers.get(s.id))});
  return true;
}
function leaveGroup(s,name){
  const g=groups.get(name);if(!g||!g.peers.has(s.id))return;
  g.peers.delete(s.id);s.groups.delete(name);
  bcast(g,s.id,{t:'pl',g:name,peer:s.id});
  if(!g.peers.size&&name!=='lobby'){keepRoom(g);groups.delete(name)}
}
const finite=n=>typeof n==='number'&&isFinite(n)&&Math.abs(n)<1e7;
function cleanPatch(s,g,pr,patch){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))return null;
  const out={};let n=0;
  for(const k of Object.keys(patch)){
    if(++n>16||k.length>12)return null;const v=patch[k];
    if(k==='p'){
      if(!Array.isArray(v)||v.length!==5||!v.every(finite))return null;
      // anti-teleporte: velocidade máxima plausível (carro ~420 px/s) + folga; se a posição for recusada 3x seguidas, ressincroniza
      const old=pr.p,now=Date.now();
      if(old&&pr._t){const dt=Math.max(.05,(now-pr._t)/1000),d=Math.hypot(v[0]-old[0],v[1]-old[1]);
        if(d>700*dt+350){pr._rej=(pr._rej||0)+1;if(pr._rej<3)continue}}
      pr._rej=0;pr._t=now;out.p=v;continue;
    }
    if(typeof v==='string'){if(v.length>1400)return null;out[k]=v}
    else if(typeof v==='number'||typeof v==='boolean'||v===null)out[k]=v;
    else if(v&&typeof v==='object'){if(JSON.stringify(v).length>1800)return null;out[k]=v}
  }
  return out;
}
function onMsg(ws,txt){
  let m;try{m=JSON.parse(txt)}catch(e){return}
  if(!m||typeof m.t!=='string')return;
  if(m.t==='hello'){
    if(ws.sess)return;
    let s=typeof m.id==='string'?sessions.get(m.id):null;
    if(s){if(s.ws&&s.ws!==ws)closeWs(s.ws,4000);clearTimeout(s.timer);s.timer=null;s.ws=ws}
    else{s={id:rid(),ws,groups:new Set(),timer:null};sessions.set(s.id,s)}
    ws.sess=s;send(s,{t:'welcome',id:s.id,ice:ICE,max:MAX_PLAYERS});
    joinGroup(s,'lobby');return;
  }
  const s=ws.sess;if(!s)return;
  ws.lastPong=Date.now();
  if(m.t==='ping'){send(s,{t:'pong',n:m.n});return}
  if(!allow(ws,m.t==='pres'?'pres':'x'))return;
  if(m.t==='pclaim'){
    const uid=m.uid;if(typeof uid!=='string'||!/^[a-f0-9]{16,32}$/.test(uid))return;
    const now=Date.now(),tr=tries.get(uid)||{n:0,t:now};if(now-tr.t>600000){tr.n=0;tr.t=now}
    if(tr.n>=12){send(s,{t:'pacct',ok:0,wait:1});return}
    const sh=typeof m.sec==='string'&&/^[a-f0-9]{16,64}$/.test(m.sec)?crypto.createHash('sha256').update(m.sec).digest('hex'):null;
    const cur=players.get(uid);
    if(cur&&cur.sh&&cur.sh!==sh){tr.n++;tries.set(uid,tr);send(s,{t:'pacct',ok:0});return}
    if(!cur){players.set(uid,{t:now,pl:null,sh});dirty=true}
    send(s,{t:'pacct',ok:1,created:!cur,has:!!(cur&&cur.pl)});return;
  }
  if(m.t==='pload'||m.t==='psave'){
    const uid=m.uid;if(typeof uid!=='string'||!/^[a-f0-9]{16,32}$/.test(uid))return;
    const sh=typeof m.sec==='string'&&/^[a-f0-9]{16,64}$/.test(m.sec)?crypto.createHash('sha256').update(m.sec).digest('hex'):null;
    const cur=players.get(uid);
    if(cur&&cur.sh&&cur.sh!==sh){if(m.t==='pload')send(s,{t:'pdata',pl:null,denied:1});return} // dono diferente: recusa
    if(m.t==='pload'){send(s,{t:'pdata',pl:cur?cur.pl:null});return}
    if(m.pl===null){players.set(uid,{t:Date.now(),pl:null,sh});dirty=true;return}
    if(m.pl&&typeof m.pl==='object'&&JSON.stringify(m.pl).length<=3000){players.set(uid,{t:Date.now(),pl:m.pl,sh});dirty=true}
    return;
  }
  const name=typeof m.g==='string'&&m.g.length<=24&&/^[a-z0-9_.-]+$/i.test(m.g)?m.g:null;
  if(!name)return;
  if(m.t==='join'){if(name==='lobby'){joinGroup(s,'lobby');return}if(s.groups.size>=4)return;joinGroup(s,name);return}
  if(m.t==='leave'){leaveGroup(s,name);return}
  const g=groups.get(name);if(!g||!g.peers.has(s.id))return;
  if(m.t==='pres'){
    const pr=g.peers.get(s.id),patch=cleanPatch(s,g,pr,m.pr);if(!patch)return;
    Object.assign(pr,patch);
    if(Object.keys(patch).length)bcast(g,s.id,{t:'pp',g:name,peer:s.id,patch});return;
  }
  if(m.t==='emit'){
    if(!TOPICS.has(m.topic)||!m.data||typeof m.data!=='object')return;
    if(JSON.stringify(m.data).length>4096)return;
    const msg={t:'emit',g:name,peer:s.id,topic:m.topic,data:m.data};
    if(m.topic==='g'){const k=m.data.k;if(typeof k!=='string'||k.length>4)return;if(!validGame(s,g,m.data))return;
      if(KV.has(k)){const id=m.data.i;if(typeof id==='string'&&id.length<48){const key=k+'|'+id;if(g.kv.size>=KV_MAX&&!g.kv.has(key))g.kv.delete(g.kv.keys().next().value);g.kv.set(key,{topic:'g',data:m.data,peer:s.id})}}}
    if(m.topic==='sig'){const to=m.data.to,t=typeof to==='string'&&sessions.get(to);if(t&&g.peers.has(to))send(t,msg);return}
    bcast(g,s.id,msg);return;
  }
}
function onClose(ws){
  const s=ws.sess;if(!s||s.ws!==ws)return;
  s.ws=null;
  s.timer=setTimeout(()=>{for(const n of [...s.groups])leaveGroup(s,n);sessions.delete(s.id)},GRACE_MS);
}
/* batimento: derruba conexões mudas (sem ping do cliente há 30 s) */
setInterval(()=>{const now=Date.now();for(const ws of conns){if(now-ws.lastPong>30000&&ws.sess)closeWs(ws,1001)}},10000);
/* o cliente manda ping a cada 3 s; contamos como sinal de vida */
server.listen(PORT,()=>console.log('Cinza Final online em http://localhost:'+PORT+'  (jogadores por sala: '+MAX_PLAYERS+')'));
