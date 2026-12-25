import { families } from "./font-reader.js";

const drop = document.querySelector("#drop");
const files = document.querySelector("#files");
const results = document.querySelector("#results");
const review = document.querySelector("#review");

async function request(body, token) {
  const headers = {"Content-Type":"application/json"};
  if (token) headers["x-admin-token"] = token;
  const res = await fetch("/api/fonts", {method:"POST",headers,body:JSON.stringify(body)});
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "提交失败，请重试");
  return data;
}

function add(parent, tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

function preview(font) {
  const form = add(results,"form");
  form.className = "font-row";
  const fields = ["英文家族名","中文家族名"].map((label,i) => {
    const input = add(form,"input");
    input.placeholder = label;
    input.setAttribute("aria-label",label);
    input.value = i ? font.zh : font.en;
    input.required = true;
    input.maxLength = 100;
    return input;
  });
  const button = add(form,"button","提交收录");
  button.className = "submit";
  const status = add(form,"output",font.en && font.zh ? "" : "请补全缺少的名称");
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true;
    fields.forEach(input => input.readOnly = true);
    status.textContent = "正在提交…";
    try {
      const [en,zh] = fields.map(input => input.value.trim());
      status.textContent = (await request({action:"submit",en,zh})).message;
      button.remove();
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
      fields.forEach(input => input.readOnly = false);
    }
  };
}

async function read(list) {
  const seen = new Set();
  for (const file of list) {
    if (file.size > 64*1024*1024 || !/\.(ttf|otf|ttc|otc)$/i.test(file.name)) {
      add(results,"p",file.name+" 超出大小限制或格式不支持");
      continue;
    }
    try {
      for (const font of families(await file.arrayBuffer())) {
        const key = font.en || font.zh;
        if (!seen.has(key)) preview(font);
        seen.add(key);
      }
    } catch {
      add(results,"p",file.name+" 无法读取字体家族名，请检查文件");
    }
  }
}

drop.onclick = () => files.click();
files.onchange = () => { read([...files.files]); files.value = ""; };
drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = e => { e.preventDefault(); drop.ondragleave(); read([...e.dataTransfer.files]); };

async function loadReview() {
  const token = localStorage.getItem("figcn_admin_token");
  if (!token) return;
  review.hidden = false;
  const rows = await request({action:"list"},token);
  if (!rows.length) add(review,"p","暂无待审核字体");
  for (const {id,en,zh,py} of rows) {
    const row = add(review,"div");
    row.className = "font-row";
    add(row,"span",[en,zh,py].join(" · "));
    for (const action of ["approve","reject"]) {
      add(row,"button",action==="approve"?"收录":"拒绝").onclick = async () => {
        try {
          await request({action,id},token);
          row.remove();
        } catch (error) { alert(error.message); }
      };
    }
  }
}
loadReview().catch(error => add(review,"p",error.message));
