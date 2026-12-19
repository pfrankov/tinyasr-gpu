// Keep the data outside both bundles. The selected language determines
// the immutable URL. No user vocabulary or query participates in it.
const revision='eb6c0874436118ba72026f6fa581c52451fb0b12';
const frequencies=new Map([
  ['de',256,'2b6d474383629dad665c2ca417cdbdda8a77a3bc27e938fbbe57d1e5af6c80bd'],
  ['en',128,'28fc57d8c5116a022c0195553d2a42e290892116cc66070741991239297d067f'],
  ['fr',128,'e0940ef5526b6c2425d865381dfb25661f4cfc4df7ccf499ffeda19f2239cc3c'],
  ['ru',384,'3408161044726381e18f0f72b7962597fc29c8408df921e5738355a80d0cebe2'],
  ['uk',256,'6cb662c642ae51a7b793186ec1473cc4c517134f96af1f50459db3961a49c7b3']
].map(([code,kib,sha256])=>[code,Object.freeze({
  name:'rank-'+code,size:kib*1024+512,sha256,
  url:'https://raw.githubusercontent.com/pfrankov/tinyasr-gpu/'+revision+'/ranking/'+code+'.bin'
})]));

export const rankModelFor=code=>frequencies.get(code.toLowerCase());
