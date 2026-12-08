const RPC=process.env.RPC; const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const rpc=async(m,p)=>{for(let i=0;i<6;i++){const r=await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:m,params:p})});if(r.status===429){await sleep(1500*(i+1));continue}const j=await r.json();if(j.error)throw new Error(JSON.stringify(j.error));return j.result}throw new Error('429')}
for(const c of process.argv.slice(2)){const sigs=await rpc('getSignaturesForAddress',[c,{limit:20}]);console.log('##',c,sigs.length)
for(const s of sigs.slice(0,8)){const t=await rpc('getTransaction',[s.signature,{encoding:'jsonParsed',maxSupportedTransactionVersion:1}]);const ixs=t.transaction.message.instructions.concat((t.meta.innerInstructions||[]).flatMap(x=>x.instructions))
 const fp=t.transaction.message.accountKeys[0].pubkey
 console.log(' ',s.signature.slice(0,10),'payer',fp.slice(0,8),ixs.map(ix=>ix.parsed?(ix.program+':'+ix.parsed.type+(ix.parsed.info?.destination===c?'->CREATOR '+(ix.parsed.info.lamports??''):'')):ix.programId.slice(0,6)).join(' '))
 await sleep(200)}}
