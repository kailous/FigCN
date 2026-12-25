// OpenType offsets in a collection are relative to the start of the file.
export function families(buffer) {
  const view = new DataView(buffer);
  const u16 = i => view.getUint16(i);
  const u32 = i => view.getUint32(i);
  const collection = u32(0) === 0x74746366;
  const count = collection ? u32(8) : 1;
  if (!count || count > 256) throw Error();
  const result = new Map();
  const decoder = new TextDecoder("utf-16be");
  for (let face = 0; face < count; face++) {
    const start = collection ? u32(12 + face*4) : 0;
    if (![0x10000,0x4f54544f,0x74727565].includes(u32(start))) throw Error();
    const tables = u16(start+4);
    if (tables > 512) throw Error();
    for (let t=0; t<tables; t++) {
      const entry = start+12+t*16;
      if (u32(entry) !== 0x6e616d65) continue;
      const offset = u32(entry+8);
      const end = offset + u32(entry+12);
      const records = u16(offset+2);
      const storage = offset+u16(offset+4);
      if (records>8192 || end>buffer.byteLength || offset+6+12*records>storage) throw Error();
      const names = {};
      for (let i=0; i<records; i++) {
        const r = offset+6+i*12;
        const platform = u16(r), lang = u16(r+4), id = u16(r+6);
        if (![1,16].includes(id) || !(platform===0 || (platform===1 && u16(r+2)===0) || (platform===3 && [0,1,10].includes(u16(r+2))))) continue;
        const size = u16(r+8), pos = storage+u16(r+10);
        if (size>512 || pos+size>end) continue;
        const value = (platform===1 ? new TextDecoder("macintosh") : decoder).decode(new Uint8Array(buffer,pos,size)).replace(/\0/g,"").trim();
        const key = /\p{Script=Han}/u.test(value) ? "zh" : "en";
        if (key==="en" && !/[a-z]/i.test(value)) continue;
        const score = (id===16 ? 2 : 0) + (lang===(key==="zh"?0x804:0x409) ? 5 : (lang&1023)===(key==="zh"?4:9) ? 3 : 0);
        if (!names[key] || score>names[key].score) names[key]={value,score};
      }
      const en = names.en?.value || "", zh = names.zh?.value || "";
      if (en || zh) result.set(en || zh,{en,zh});
      break;
    }
  }
  if (!result.size) throw Error();
  return [...result.values()];
}
