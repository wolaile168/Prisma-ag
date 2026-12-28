#!/usr/bin/env node
'use strict';
// Prisma lightweight adaptation of nodejs-argo: pure Node, zero deps,
// no sing-box/cloudflared binaries (avoids Prisma OOM). VLESS over WS only.
const http=require('http'),net=require('net'),crypto=require('crypto'),fs=require('fs'),path=require('path');
const PORT=Number(process.env.PORT||3000);
const UUID=(process.env.UUID||crypto.randomUUID()).toLowerCase();
const NAME=process.env.NAME||'Prisma';
const SUB_PATH=(process.env.SUB_PATH||'sub').replace(/^\/+/, '');
const WS_PATH=process.env.WS_PATH||'/vless-argo';
const uuidBytes=Buffer.from(UUID.replace(/-/g,''),'hex');
function subLink(req){
  const host=String(req.headers.host||'localhost').split(':')[0];
  const q=new URLSearchParams({encryption:'none',security:'tls',sni:host,type:'ws',host,path:WS_PATH});
  return `vless://${UUID}@${host}:443?${q}#${encodeURIComponent(NAME)}`;
}
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://x');
  if(u.pathname==='/'+SUB_PATH){res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(Buffer.from(subLink(req)).toString('base64'));}
  if(u.pathname==='/health'){res.writeHead(200,{'Content-Type':'text/plain'});return res.end('ok');}
  if(u.pathname==='/'){
    try{const html=fs.readFileSync(path.join(__dirname,'index.html'));res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(html);}
    catch{res.writeHead(200,{'Content-Type':'text/plain'});return res.end('Hello World');}
  }
  res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not Found');
});
function frame(op,payload){
  const len=payload.length;let head;
  if(len<126){head=Buffer.alloc(2);head[1]=len;}
  else if(len<65536){head=Buffer.alloc(4);head[1]=126;head.writeUInt16BE(len,2);}
  else{head=Buffer.alloc(10);head[1]=127;head.writeBigUInt64BE(BigInt(len),2);}
  head[0]=0x80|op;return Buffer.concat([head,payload]);
}
function parseVless(buf){
  if(buf.length<18)return null;
  if(buf[0]!==0||!buf.subarray(1,17).equals(uuidBytes))return false;
  let i=18+buf[17];
  if(buf.length<i+4)return null;
  const cmd=buf[i];i++;
  if(cmd!==1)return false;
  const port=buf.readUInt16BE(i);i+=2;
  const type=buf[i];i++;
  let host;
  if(type===1){if(buf.length<i+4)return null;host=[...buf.subarray(i,i+4)].join('.');i+=4;}
  else if(type===2){if(buf.length<i+1)return null;const l=buf[i];i++;if(buf.length<i+l)return null;host=buf.subarray(i,i+l).toString();i+=l;}
  else if(type===3){if(buf.length<i+16)return null;const p=[];for(let j=0;j<16;j+=2)p.push(buf.readUInt16BE(i+j).toString(16));host=p.join(':');i+=16;}
  else return false;
  return{host,port,payload:buf.subarray(i)};
}
server.on('upgrade',(req,socket,head)=>{
  const u=new URL(req.url,'http://x');
  const key=req.headers['sec-websocket-key'];
  if(u.pathname!==WS_PATH||!key)return socket.destroy();
  const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const proto=String(req.headers['sec-websocket-protocol']||'').split(',')[0].trim();
  let hs='HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n';
  if(proto)hs+='Sec-WebSocket-Protocol: '+proto+'\r\n';
  socket.write(hs+'\r\n');socket.setNoDelay(true);
  let buf=Buffer.alloc(0),frag=[],remote=null,pending=Buffer.alloc(0),replied=false;
  const close=()=>{try{socket.destroy();}catch{}try{remote&&remote.destroy();}catch{}};
  function onMessage(msg){
    if(remote){if(!remote.write(msg))socket.pause();return;}
    pending=Buffer.concat([pending,msg]);
    const r=parseVless(pending);
    if(r===null)return;
    if(r===false)return close();
    remote=net.connect(r.port,r.host,()=>{
      if(!replied){replied=true;socket.write(frame(2,Buffer.from([0,0])));}
      if(r.payload.length)remote.write(r.payload);
    });
    remote.setNoDelay(true);
    remote.on('data',d=>{if(!socket.write(frame(2,d)))remote.pause();});
    remote.on('drain',()=>socket.resume());
    remote.on('error',close);remote.on('close',close);
  }
  socket.on('drain',()=>remote&&remote.resume());
  if(proto&&/^[A-Za-z0-9_-]+$/.test(proto)){try{const ed=Buffer.from(proto,'base64url');if(ed.length)onMessage(ed);}catch{}}
  function feed(chunk){
    buf=Buffer.concat([buf,chunk]);
    for(;;){
      if(buf.length<2)return;
      const fin=buf[0]&0x80,op=buf[0]&0x0f,masked=buf[1]&0x80;
      let len=buf[1]&0x7f,i=2;
      if(len===126){if(buf.length<i+2)return;len=buf.readUInt16BE(i);i+=2;}
      else if(len===127){if(buf.length<i+8)return;len=Number(buf.readBigUInt64BE(i));i+=8;}
      let mask=null;
      if(masked){if(buf.length<i+4)return;mask=buf.subarray(i,i+4);i+=4;}
      if(buf.length<i+len)return;
      let payload=Buffer.from(buf.subarray(i,i+len));
      buf=buf.subarray(i+len);
      if(mask)for(let j=0;j<payload.length;j++)payload[j]^=mask[j&3];
      if(op===8)return close();
      if(op===9){socket.write(frame(10,payload));continue;}
      if(op===10)continue;
      if(op!==0)frag=[payload];else frag.push(payload);
      if(fin){const msg=Buffer.concat(frag);frag=[];onMessage(msg);}
    }
  }
  socket.on('data',feed);
  if(head&&head.length)feed(head);
  socket.on('error',close);socket.on('close',()=>{try{remote&&remote.destroy();}catch{}});
});
server.listen(PORT,'0.0.0.0',()=>console.log(`listening on ${PORT}, ws=${WS_PATH}, sub=/${SUB_PATH}`));
