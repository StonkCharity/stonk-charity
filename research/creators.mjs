import { LaunchpadPool } from '@raydium-io/raydium-sdk-v2'
import { PublicKey } from '@solana/web3.js'
const RPC=process.env.RPC
const rpc=async(m,p)=>{const r=await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:m,params:p})});const j=await r.json();if(j.error)throw new Error(JSON.stringify(j.error));return j.result}
const L=[];for(let page=1;page<=4;page++){const j=await (await fetch(`https://stonkfun.xyz/api/public/v1/launches?pageSize=100&page=${page}&mode=standard`)).json();L.push(...j.data.launches)}
const std=L.filter(l=>l.launchpad==='launchlab')
console.log('standard launchlab launches',std.length)
let same=0,diff=[],offcurve=[]
for(let i=0;i<std.length;i+=100){const chunk=std.slice(i,i+100);const accs=await rpc('getMultipleAccounts',[chunk.map(l=>l.pool),{encoding:'base64'}])
 accs.value.forEach((a,k)=>{if(!a)return;const p=LaunchpadPool.decode(Buffer.from(a.data[0],'base64'));const c=p.creator.toBase58();const l=chunk[k]
  if(c===l.creator)same++;else diff.push([l.mint,l.creator,c]); if(!PublicKey.isOnCurve(p.creator.toBytes()))offcurve.push([l.mint,c,l.quote.symbol])})}
console.log('pool.creator == api creator:',same,'differ:',diff.length,diff.slice(0,5)); console.log('offcurve creators',offcurve.length,offcurve.slice(0,10))
// payer vs creator on a sample
let payerDiff=[]
for(const l of std.slice(0,60)){const s=await rpc('getSignaturesForAddress',[l.pool,{limit:1000}]);const first=s.at(-1);const t=await rpc('getTransaction',[first.signature,{encoding:'json',maxSupportedTransactionVersion:1}]);const payer=t.transaction.message.accountKeys[0];if(payer!==l.creator)payerDiff.push([l.mint,l.creator,payer,first.signature.slice(0,10)])}
console.log('payer != creator in first 60:',payerDiff.length,payerDiff.slice(0,8))
