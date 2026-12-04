import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Level } from 'level';
import { isAddress, isHexString, getAddress } from 'ethers';
import { openChain, ROOT } from './chain.mjs';
import { makeOrders, HttpError } from './orders.mjs';
import { blockBrief, validateOffer } from './offer.mjs';

const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8',
  '.md':'text/markdown; charset=utf-8', '.woff2':'font/woff2', '.woff':'font/woff', '.json':'application/json' };
async function jsonBody(req) {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415,'Send application/json.');
  let size = 0; const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 96 * 1024) throw new HttpError(413,'Request is too large.');
    chunks.push(c);
  }
  try { const obj = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj; }
  catch { /* respond with one public parse error */ }
  throw new HttpError(400,'Expected a JSON object.');
}
function output(res, code, obj) {
  res.writeHead(code,{'Content-Type':mime['.json'],'Cache-Control':'no-store'});
  res.end(JSON.stringify(obj));
}
export async function startApp(options = {}) {
  const offer = validateOffer(options.offer ?? blockBrief);
  const mode = options.mode ?? process.env.CLAIMCHECK_MODE ?? 'demo';
  if (!['demo','live'].includes(mode)) throw new Error('CLAIMCHECK_MODE must be demo or live.');
  const address = options.contractAddress ?? process.env.CLAIMCHECK_ADDRESS;
  if (mode === 'live' && !isAddress(address ?? '')) throw new Error('Set the deployed CLAIMCHECK_ADDRESS for live mode.');
  const base = options.stateDir ?? process.env.CLAIMCHECK_DATA ?? path.join(ROOT,'.state');
  const stateDir = path.join(base,mode === 'demo' ? 'demo' : 'bsc-' + address.toLowerCase());
  await fs.mkdir(stateDir,{recursive:true});
  const db = new Level(path.join(stateDir,'orders'),{valueEncoding:'json'});
  await db.open();
  let chain;
  try {
    chain = await openChain({ mode,stateDir,rpcUrl:options.rpcUrl ?? process.env.BSC_RPC_URL,contractAddress:address },db);
    const prior = await db.get('offer');
    if (prior && (prior.path !== offer.path || prior.name !== offer.name)) throw new Error('This deployment already serves a different offer.');
    if (!prior) await db.put('offer',{path:offer.path,name:offer.name},{sync:true});
    Object.assign(chain.config,{resource:offer.path,service:offer.name});
  } catch (e) { if (chain) await chain.close(); await db.close(); throw e; }
  const orders = makeOrders(db,chain,offer);
  const server = http.createServer(async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    try {
      const url = new URL(req.url,'http://localhost'), route = url.pathname;
      if (mode === 'demo' && !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host || ''))
        throw new HttpError(403,'Demo requests must use a loopback host.');
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new HttpError(403,'Cross-origin request declined.');
      const key = /^Bearer (0x[0-9a-f]{64})$/i.exec(req.headers.authorization ?? '')?.[1];
      if (req.method === 'GET' && route === '/api/config') return output(res,200,chain.config);
      if (req.method === 'GET' && route === offer.path) {
        const id = req.headers['x-claimcheck-order'];
        if (!id) return output(res,402,{ protocol:'claimcheck/v1', service:offer.name, amount:chain.config.price,
          token:chain.config.token, registry:chain.config.registry, chainId:chain.config.chainId, reserve:'PUT /api/orders/{orderId}' });
        if (!isHexString(id,32)) throw new HttpError(400,'Expected a 32-byte order ID.');
        const result = await orders.recover(id,key);
        if (result.state === 'waiting') return output(res,202,result);
        res.writeHead(200,{'Content-Type':mime['.json'],'Cache-Control':'no-store','X-Result-Hash':result.receipt.resultHash});
        res.end(result.receipt.resultBody); return;
      }
      if (req.method === 'GET' && route === '/api/wallet') {
        const buyer = url.searchParams.get('address');
        if (!isAddress(buyer ?? '')) throw new HttpError(400,'Enter your wallet address.');
        const [ids,allowance] = await Promise.all([chain.identity.balanceOf(buyer),chain.dollar.allowance(buyer,chain.config.registry)]);
        return output(res,200,{ buyer:getAddress(buyer), holder:ids > 0n, allowance:allowance.toString() });
      }
      if (req.method === 'POST' && route === '/api/verify') return output(res,200,await orders.verify(await jsonBody(req)));
      const match = /^\/api\/orders\/(0x[0-9a-fA-F]{64})(?:\/(status|result|demo-pay))?$/.exec(route);
      if (match) {
        const [, id, op] = match;
        if (req.method === 'PUT' && !op) return output(res,200,await orders.create(id,await jsonBody(req)));
        if (req.method === 'GET' && op === 'status') {
          const record = await orders.authorized(id,key);
          return output(res,200,{ order:orders.publicOrder(record), ...await orders.status(record,true) });
        }
        if (req.method === 'GET' && op === 'result') {
          const result = await orders.recover(id,key);
          return output(res,result.state === 'waiting' ? 202 : 200,result);
        }
        if (req.method === 'POST' && op === 'demo-pay' && mode === 'demo') {
          const input = await jsonBody(req);
          if (typeof input.dropResponse !== 'boolean') throw new HttpError(400,'Choose how the response is delivered.');
          const result = await orders.demoPay(id,key);
          if (input.dropResponse) { res.destroy(); return; }
          return output(res,200,result);
        }
      }
      if (req.method !== 'GET' || route.startsWith('/api/')) throw new HttpError(404,'Unknown route.');
      const publicFile = route === '/' ? 'index.html' : route === '/try' ? 'try.html' : route.slice(1);
      const allow = /^(index\.html|try\.html|try\.js|app\.js|style\.css|assets\/[A-Za-z0-9_.-]+\.(?:woff2?|png))$/.test(publicFile);
      if (!allow && publicFile !== 'skill.md') throw new HttpError(404,'Page not found.');
      const file = publicFile === 'skill.md' ? path.join(ROOT,'skill.md') : path.join(ROOT,'build/site',publicFile);
      const data = await fs.readFile(file);
      res.writeHead(200,{'Content-Type':mime[path.extname(file)] ?? 'application/octet-stream'});res.end(data);
    } catch (e) {
      if (res.destroyed || res.headersSent) return;
      const code = e instanceof HttpError ? e.status : (e.code === 'ENOENT' ? 404 : 503);
      output(res,code,{error:e instanceof HttpError ? e.message : (code === 404 ? 'File not found.' : 'Could not confirm the current state. Keep this order and check again.')});
    }
  });
  try {
    await new Promise((resolve,reject) => server.once('error',reject).listen(options.port ?? Number(process.env.PORT ?? 4317),
      mode === 'demo' ? '127.0.0.1' : (options.host ?? process.env.HOST ?? '127.0.0.1'),resolve));
  } catch (e) { await chain.close(); await db.close(); throw e; }
  return { server, chain, orders, db, url:'http://127.0.0.1:' + server.address().port,
    async close() { await new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }); await chain.close(); await db.close(); } };
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const app = await startApp();
  console.log('Claimcheck · ' + app.chain.config.mode + ' · ' + app.url);
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig,async () => { await app.close(); process.exit(0); });
}
