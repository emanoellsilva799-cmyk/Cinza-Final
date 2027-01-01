// Cinza Final · online P2P: o celular de quem cria a sala é o anfitrião (sem servidor próprio)
window.CinzaSocket=class{
  constructor(){this.readyState=0;this.id=Math.random().toString(36).slice(2,14);this.peer=null;this.host=null;this.up=null;this.room=null;
    setTimeout(()=>{this.readyState=1;this.onopen&&this.onopen()},0)}
  ret(o){setTimeout(()=>{this.readyState===1&&this.onmessage&&this.onmessage({data:JSON.stringify(o)})},0)}
  send(txt){const m=JSON.parse(txt);
    if(m.t==='hello'){if(m.id)this.id=m.id;return this.ret({t:'welcome',id:this.id,max:10,ice:[{urls:'stun:stun.l.google.com:19302'}]})}
    if(m.t==='ping')return this.ret({t:'pong',n:m.n});
    if(m.g==='lobby'){if(m.t==='join')this.ret({t:'peers',g:'lobby',list:[{peer:this.id,presence:{}}]});return}
    if(!m.g)return;
    if(m.t==='join')return this.enter(m.g);
    if(m.t==='leave')return this.drop();
    if(this.host)this.handle(this.id,m);else if(this.up&&this.up.open)this.up.send(txt)}
  enter(g){this.drop();this.room=g;const opt=window.CINZA_PEER||{},rid='cinzafinal3d-'+g;
    const p=this.peer=new Peer(rid,opt);
    p.on('open',()=>{ // ninguém usa este código: eu sou o anfitrião
      this.host={m:new Map(),kv:new Map()};this.add(this.id,o=>this.ret(o))});
    p.on('connection',c=>{let id=null;
      c.on('data',t=>{let m;try{m=JSON.parse(t)}catch(e){return}
        if(m.t==='hi'&&!id){id=String(m.id).slice(0,24);if(this.host.m.size>=10){c.send(JSON.stringify({t:'err',g,code:'full'}));return}this.add(id,o=>c.open&&c.send(JSON.stringify(o)))}
        else if(id&&m.g===g){if(m.t==='leave')this.del(id);else this.handle(id,m)}});
      c.on('close',()=>id&&this.del(id))});
    p.on('error',e=>{if(e.type!=='unavailable-id'){if(!this.host)this.fail();return}
      p.destroy();const q=this.peer=new Peer(opt); // a sala já existe: entro nela
      q.on('open',()=>{const c=this.up=q.connect(rid,{reliable:true});
        c.on('open',()=>c.send(JSON.stringify({t:'hi',id:this.id})));
        c.on('data',t=>this.ret(JSON.parse(t)));
        c.on('close',()=>{if(this.up===c)this.fail()})});
      q.on('error',()=>this.fail())})}
  add(id,send){const h=this.host,g=this.room;h.m.set(id,{send,pr:{}});
    send({t:'peers',g,list:[...h.m].map(([peer,x])=>({peer,presence:x.pr}))});
    for(const v of h.kv.values())send({t:'replay',g,list:[v]});
    this.all(id,{t:'pp',g,peer:id,patch:{}})}
  del(id){if(this.host&&this.host.m.delete(id))this.all(id,{t:'pl',g:this.room,peer:id})}
  all(ex,o){for(const [i,x] of this.host.m)if(i!==ex)x.send(o)}
  handle(id,m){const h=this.host,g=this.room,me=h.m.get(id);if(!me)return;
    if(m.t==='pres'){Object.assign(me.pr,m.pr);this.all(id,{t:'pp',g,peer:id,patch:m.pr});return}
    if(m.t!=='emit'||!m.data)return;
    const o={t:'emit',g,peer:id,topic:m.topic,data:m.data};
    if(m.topic==='sig'){const to=h.m.get(m.data.to);if(to)to.send(o);return}
    if(m.topic==='g'&&(new Set(['door','op','zk','vp','wn','fk'])).has(m.data.k)&&typeof m.data.i==='string'){if(h.kv.size>4000)h.kv.delete(h.kv.keys().next().value);h.kv.set(m.data.k+'|'+m.data.i,{topic:'g',data:m.data,peer:id})}
    this.all(id,o)}
  drop(){const p=this.peer;this.peer=this.host=this.up=this.room=null;if(p)p.destroy()}
  fail(){if(this.readyState===3)return;this.readyState=3;this.drop();this.onclose&&this.onclose()}
  close(){this.fail()}
};
