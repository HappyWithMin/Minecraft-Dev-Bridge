import fs from 'node:fs';
import path from 'node:path';

// Detect the observed UTF-8/CP936 conversion without storing corrupt directory names in source.
const damaged=new Set(['我的世界','技能库','樱谷手册','分篇原稿'].map(s=>new TextDecoder('gbk').decode(Buffer.from(s))));
export function checkPath(value,label='path'){
  if(typeof value!=='string'||!value.trim()||value.includes('\0')||!value.isWellFormed())throw Error('Invalid '+label);
  if(value.includes('\uFFFD')||value.split(/[\\/]/).some(x=>damaged.has(x)))
    throw Error('Suspect UTF-8/GBK path encoding in '+label+'; supply the original UTF-8 path');
  return value;
}
export function labPath(value) {
  checkPath(value,'lab root');
  if(!path.isAbsolute(value)||path.resolve(value)===path.parse(path.resolve(value)).root)throw Error('Invalid lab root: use an absolute subdirectory');
  return path.resolve(value);
}
export function readJson(file) {
  const text=new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(file));
  return JSON.parse(text);
}
