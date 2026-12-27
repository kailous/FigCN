import { families } from "./font-reader.js";

const drop = document.querySelector("#drop");
const files = document.querySelector("#files");
const results = document.querySelector("#results");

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
      await refresh();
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

const search = document.querySelector("#search");
const notice = document.querySelector("#notice");
const reload = document.querySelector("#refresh");
let catalog;
let generation = 0;
let displayedRevision = 0;
let admin;
try { admin = localStorage.getItem("figcn_admin_token"); } catch {}

const panel = document.querySelector("#publication");
const retry = panel.querySelector("#dispatch");
const message = panel.querySelector("#dispatch-message");
function reportDispatch(result) {
  message.textContent = result.triggered ? "已请求 GitHub 发布，请稍后刷新清单。" :
    result.canDispatch ? "未能确认发布请求，请检查 GitHub 进度后重试。" :
    "请前往 GitHub，点击 Run workflow，选择 main 并确认运行。";
}

async function refreshPublication(current) {
  try {
    const data = await request({action:"publication"},admin);
    if (current !== generation) return;
    const link = panel.querySelector("#workflow");
    link.href = data.workflow;
    link.textContent = data.canDispatch ? "查看发布进度" : "前往 GitHub 手动发布";
    retry.hidden = !data.canDispatch;
    const queue = panel.querySelector("#queue");
    queue.textContent = data.waiting === null ? "暂时无法核对线上清单。" :
      data.waiting.length ? "已审核，尚未同步至官网（"+data.waiting.length+"） "+data.waiting.map(r=>r.zh).join("、") :
      "已审核的字体均已同步至官网。";
    if (!data.canDispatch && data.waiting?.length) reportDispatch(data);
    if (data.waiting?.length === 0) message.textContent = "";
    const latest = panel.querySelector("#latest-run");
    latest.hidden = !data.latest;
    if (data.latest) {
      const state = {success:"成功",failure:"失败",cancelled:"已取消",in_progress:"运行中",queued:"排队中",waiting:"等待中"}[data.latest.state] || data.latest.state;
      latest.href = data.latest.url;
      latest.textContent = "最近一次运行 · "+state+" · "+new Date(data.latest.started).toLocaleString();
    }
    panel.hidden = false;
  } catch {
    if (current === generation) panel.hidden = true;
  }
}
retry.onclick = async () => {
  retry.disabled = true;
  try {
    reportDispatch(await request({action:"dispatch"},admin));
    await refreshPublication(generation);
  } catch (error) { message.textContent = error.message; }
  finally { retry.disabled = false; }
};

function render() {
  if (!catalog) return;
  const normalize = s => s.toLowerCase().replace(/[\s_-]/g,"");
  const q = normalize(search.value);
  for (const kind of ["pending","approved"]) {
    const section = document.getElementById(kind);
    const target = section.querySelector(".entries");
    const all = catalog[kind];
    const rows = all.filter(row => [row.zh,row.en,row.py].some(v => normalize(v).includes(q)));
    section.querySelector("h2 span").textContent = q ? rows.length+" / "+all.length : all.length;
    target.replaceChildren();
    if (!rows.length) {
      add(target,"p",q ? "没有匹配的字体" : "暂无待审核字体").className = "empty";
      continue;
    }
    const table = add(target,"table");
    const head = table.createTHead().insertRow();
    const actions = kind === "pending" && admin;
    for (const title of ["中文名","英文家族名","拼音 / 简拼",...(actions ? ["审核"] : [])]) add(head,"th",title);
    const body = table.createTBody();
    for (const {id,en,zh,py} of rows) {
      const row = body.insertRow();
      for (const value of [zh,en,py || "—"]) row.insertCell().textContent = value;
      if (!actions) continue;
      const cell = row.insertCell();
      for (const action of ["approve","reject"]) {
        const label = action === "approve" ? "收录" : "拒绝";
        add(cell,"button",label).onclick = async () => {
          if (!confirm("确认"+label+"「"+zh+" · "+en+"」？")) return;
          try {
            const result = await request({action,id,dispatch:action==="approve"},admin);
            if (action==="approve") reportDispatch(result);
            await refresh();
          } catch (error) { alert(error.message); }
        };
      }
    }
  }
}

async function refresh() {
  const current = ++generation;
  reload.disabled = true;
  if (admin) void refreshPublication(current);
  try {
    const res = await fetch("/api/fonts?catalog=1",{cache:"no-store"});
    if (!res.ok) throw Error();
    const next = await res.json();
    if (current !== generation) return;
    const revision = Number(res.headers.get("X-FigCN-Revision"));
    const stale = res.headers.get("X-FigCN-Stale")==="1" || revision < displayedRevision;
    if (revision >= displayedRevision) {
      displayedRevision = revision;
      catalog = next;
    }
    notice.textContent = stale ? "暂时无法确认最新版本，当前显示上次可用的清单。请稍后刷新。" :
      revision ? "已载入词典第 "+revision+" 版" : "";
    render();
  } catch {
    if (current === generation) notice.textContent = "清单加载失败，请点击刷新清单重试。";
  } finally {
    if (current === generation) reload.disabled = false;
  }
}
search.oninput = render;
reload.onclick = refresh;
// Check the small public manifest first. Avoid querying the admin API on every tick.
let checking = false;
async function checkRelease() {
  if (document.hidden || checking || reload.disabled) return;
  checking = true;
  try {
    const res = await fetch("/data/manifest.json",{cache:"no-store",signal:AbortSignal.timeout(10000)});
    if (!res.ok) return;
    const manifest = await res.json();
    if (manifest.schema === 1 && manifest.version > displayedRevision && !reload.disabled)
      await refresh();
  } catch { /* Leave the current list visible and retry on the next tick. */ }
  finally { checking = false; }
}
window.addEventListener("focus",refresh);
document.addEventListener("visibilitychange",checkRelease);
setInterval(checkRelease,30000);
refresh();
