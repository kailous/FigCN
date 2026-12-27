import {config} from "./dictionaries.js";

const source = new URL(config.dictionaries.source);
const [,owner,repo] = source.pathname.split("/");
if (source.origin !== "https://raw.githubusercontent.com" || owner !== "kailous" || !/^[\w.-]+$/.test(repo))
  throw Error("Invalid dictionary repository");
const path = owner+"/"+repo+"/actions/workflows/publish-dictionaries.yml";
export const workflow = "https://github.com/"+path;
const api = "https://api.github.com/repos/"+path;

export async function publication(dispatch=false) {
  const token = process.env.FIGCN_DISPATCH_TOKEN;
  const info = {workflow,canDispatch:Boolean(token)};
  if (dispatch && !token) return {...info,triggered:false};
  try {
    const headers = {Accept:"application/vnd.github+json"};
    if (dispatch) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer "+token;
    const response = await fetch(api+(dispatch?"/dispatches":"/runs?branch=main&per_page=1"),{
      method:dispatch?"POST":"GET",headers,redirect:"error",signal:AbortSignal.timeout(4500),
      ...(dispatch?{body:JSON.stringify({ref:"main"})}:{})
    });
    if (!response.ok) throw Error();
    if (dispatch) return {...info,triggered:true};
    const [run] = (await response.json()).workflow_runs;
    if (run && Number.isSafeInteger(run.id)) {
      info.latest = {url:"https://github.com/"+owner+"/"+repo+"/actions/runs/"+run.id,
        state:run.conclusion || run.status, started:run.created_at};
    }
  } catch {
    return {...info,unavailable:true,...(dispatch?{triggered:false}:{})};
  }
  return info;
}
