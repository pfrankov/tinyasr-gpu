// Keep the data outside both bundles. The selected language determines
// the immutable URL. No user vocabulary or query participates in it.
const revision='def229ccd068c59a1a0557dee2bc22802fa6d2bb';
const frequencies=new Map([
  ['de',640,'ee76a6661754f1069a833239bf2605cd482c9e7e3f84d0786961e0685152df51'],
  ['en',320,'75f4c64696210cf1fa50183ea99211104e848d14ed3af43f619c984eb76b7d84'],
  ['fr',320,'f7e6e5c3ec93d66e3fcc56c0dece6b73b34898b993013137e66162fe03285dfb'],
  ['ru',960,'0f7f98b3d218d568bd3d521ca31b22a2c841346284610caf4295fca186a9d488'],
  ['uk',640,'39370b65b979179639f57921fba720b2418abeb6ea1e49f3f9c64ab199cd7983']
].map(([code,kib,sha256])=>[code,Object.freeze({
  name:'rank-'+code,size:kib*1024+512,sha256,
  url:'https://raw.githubusercontent.com/pfrankov/tinyasr-gpu/'+revision+'/ranking/tables/'+code+'.bin'
})]));

export const rankModelFor=code=>frequencies.get(code.toLowerCase());
