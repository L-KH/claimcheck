import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { getAddress, isHexString } from 'ethers';
import { ROOT } from '../server/chain.mjs';
import { buildDeployment } from './deployment.mjs';
import { defaultRPC, quoteDeployment } from './deployment-quote.mjs';
import { checkDeployment } from './release-check.mjs';

const {values}=parseArgs({options:{merchant:{type:'string'},from:{type:'string'},price:{type:'string'},port:{type:'string'}}});
const signer=getAddress(values.from),plan=await buildDeployment(values.merchant,values.price);
const rpcUrl=process.env.BSC_RPC_URL||defaultRPC, port=Number(values.port??4318);
if (!Number.isInteger(port)||port<0||port>65535) throw new Error('Invalid local port.');
const page=await fs.readFile(path.join(ROOT,'scripts/operator/index.html'));
const js=await fs.readFile(path.join(ROOT,'scripts/operator/review.js'));
const css=await fs.readFile(path.join(ROOT,'build/site/style.css'));
const server=http.createServer(async(req,res)=>{
  const host='127.0.0.1:'+server.address().port;
  const send=(status,type,data)=>{res.writeHead(status,{'Content-Type':type});res.end(data);};
  const json=(status,data)=>send(status,'application/json',JSON.stringify(data));
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if(req.headers.host!==host || (req.headers.origin && req.headers.origin!=='http://'+host))return json(403,{error:'Use the local operator origin.'});
  try{
    if(req.method==='GET'){
      if(req.url==='/')return send(200,'text/html; charset=utf-8',page);
      if(req.url==='/review.js')return send(200,'text/javascript',js);
      if(req.url==='/style.css')return send(200,'text/css',css);
      if(/^\/assets\/[A-Za-z0-9_.-]+\.woff2?$/.test(req.url)){
        const font=await fs.readFile(path.join(ROOT,'build/site',req.url.slice(1)));
        return send(200,req.url.endsWith('.woff2')?'font/woff2':'font/woff',font);
      }
      if(req.url==='/quote')return json(200,await quoteDeployment(plan,signer,rpcUrl));
      const match=/^\/receipt\/(0x[0-9a-f]{64})$/i.exec(req.url);
      if(match && isHexString(match[1],32)){
        const status=await checkDeployment(plan,signer,match[1],rpcUrl);
        if(status.state==='finalized'){
          const dir=process.env.CLAIMCHECK_OPERATOR_DATA||path.join(ROOT,'.state','release');
          await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,status.transactionHash+'.json'),JSON.stringify(status,null,2));
        }
        return json(200,status);
      }
    }
    return json(404,{error:'Unknown operator route.'});
  }catch(e){return json(503,{error:e.message});}
});
server.listen(port,'127.0.0.1',()=>console.log('Local Claimcheck deployment review at http://127.0.0.1:'+server.address().port));
