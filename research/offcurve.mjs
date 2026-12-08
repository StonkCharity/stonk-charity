import { PublicKey } from '@solana/web3.js'
const RPC=process.env.RPC; const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const rpc=async(m,p)=>{for(let i=0;i<6;i++){const r=await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:m,params:p})});if(r.status===429){await sleep(1500*(i+1));continue}const j=await r.json();if(j.error)throw new Error(JSON.stringify(j.error));return j.result}throw new Error('429')}
const TK=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),ATA=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const rows=[['BggREAxfBprBfsbxPTXcBUHcTPkL93ZBZW9KL5QsaXwu','HMJgdqKA3GcUR2MSUb6xmBhEAtrRsYjuepy7ZLCL4UR4'],['J65M6pv5Tfp4CCDUjXBme6XL4CXJyreEvD1Nb9XX4dND','6un4gfTWuSwmbbwwR8YwYqRpxz8hq21Fo8CpjAoEw6WG'],['778KVEujWXfqDPh9Sqx6y2aM4DMWvkBs4zY3q8g4AzfD','3e4oMZYEaN7P4B5RwxpENDH77hydnuswAoG5Gie3Z379'],['7rJYNa7ZvYN9e9aQUSXqZ7N3sQWW9KtwQY2vYXjMGgGz','GfA8esY68iACp41y2aKaJuJ4H8CVAyF1JsmheqSPV3ih'],['FA29Siw7Mro7zjUqS6iBfqDyhSkdfjzFSq71mT6VzN4f','DGetvSvafpPy3btEg9DtmUYvKAsvfh8nKETiNsoscPnU'],['87y46G5TSB3V2CWb8sGf254E3cYvDpSZYP5gqdiBrkud','2V1kZkGkPtH8pWeGSssendtXnHNB7pkHyRa3MVx3j4bp']]
const WSOL=new PublicKey('So11111111111111111111111111111111111111112')
for(const [mint,c] of rows){const owner=new PublicKey(c)
 const info=await rpc('getAccountInfo',[c,{encoding:'base64'}])
 const ata=PublicKey.findProgramAddressSync([owner.toBytes(),TK.toBytes(),WSOL.toBytes()],ATA)[0].toBase58()
 const sigs=await rpc('getSignaturesForAddress',[ata,{limit:50}])
 const tok=await (await fetch(`https://stonkfun.xyz/api/public/v1/tokens/${mint}`)).json()
 let fromF=0, sample
 for(const s of sigs.slice(0,6)){const t=await rpc('getTransaction',[s.signature,{encoding:'json',maxSupportedTransactionVersion:1}]);if(t&&t.transaction.message.accountKeys[0]==='5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG'){fromF++;sample=s.signature}}
 console.log(mint.slice(0,8),'creator',c.slice(0,8),'owner',info.value?.owner??'(no account)','ataSigs',sigs.length,'fromForwarder(of first 6)',fromF,sample?.slice(0,16)??'','vol24h',tok.data?.token?.volume24hUsd??tok.data?.token?.volume24h??JSON.stringify(tok).slice(0,80))
 await sleep(300)}
