import {createHash, timingSafeEqual} from 'node:crypto';

const digest = s => createHash('sha256').update(s).digest();
const idOK = id => typeof id === 'string' && /^[1-9]\d{14,21}$/.test(id);
export function parseLink(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const u = new URL(raw.trim());
    if (!['https://figma.com','https://www.figma.com'].includes(u.origin) || u.username || u.password) return null;
    const id = u.pathname.match(/^\/community\/plugin\/(\d+)(?:\/[^/]+)?\/?$/)?.[1];
    return idOK(id) ? id : null;
  } catch { return null; }
}

function entry(data) {
  const text = (v, n, chinese = false) => typeof v === 'string' && v.trim() === v && v.length > 0 &&
    v.length <= n && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(v) && (!chinese || /\p{Script=Han}/u.test(v));
  const {name, zh, creator, tagline, shortZh, keywords} = data || {};
  if (!text(name,200) || !text(zh,60,true) || !text(creator,200) || !text(tagline,800) ||
      !text(shortZh,240,true) || !Array.isArray(keywords) || !keywords.length ||
      keywords.length>12 || !keywords.every(k=>text(k,32,true))) return null;
  return {name, zh, creator, tagline, shortZh, keywords:[...new Set(keywords)]};
}

export function handlerFor(connect) {
  return async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    const error = (status,message) => res.status(status).json({error:message});
    if (!['GET','POST'].includes(req.method)) return error(405,'不支持该请求');
    const {action,id,revision,link,record} = req.body || {};
    const read = req.method === 'GET';
    if (!read && action !== 'submit') {
      const secret = process.env.ADMIN_TOKEN;
      if (!secret || !timingSafeEqual(digest(secret),digest(String(req.headers['x-admin-token']||''))))
        return error(403,'请先连接管理员账号');
    }
    const pluginID = parseLink(link);
    if (!read && action==='submit' && !pluginID) return error(400,'请粘贴 Figma Community 插件链接');
    try {
      const sql = connect();
      await sql`CREATE TABLE IF NOT EXISTS figcn_plugins (
        id text PRIMARY KEY, state text NOT NULL DEFAULT 'pending', record jsonb,
        revision integer NOT NULL DEFAULT 0, source text NOT NULL,
        created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now())`;
      const archive = read && req.query?.archive === '1';
      if (archive || (!read && action!=='submit' && action!=='list')) {
        await sql`CREATE TABLE IF NOT EXISTS figcn_plugin_history (
          id text NOT NULL, revision integer NOT NULL, state text NOT NULL, record jsonb,
          PRIMARY KEY(id,revision))`;
      }
      if (archive) {
        const history = await sql`SELECT id,revision,state,record FROM figcn_plugin_history
          UNION SELECT id,revision,state,record FROM figcn_plugins WHERE state='published'
          ORDER BY id,revision`;
        return res.json({schema:1,history});
      }
      if (read) {
        const rows = await sql`SELECT id,revision,record FROM figcn_plugins WHERE state='published' ORDER BY id`;
        const plugins = Object.fromEntries(rows.map(row=>[row.id,{...row.record,revision:row.revision}]));
        return res.json({schema:1, version:digest(JSON.stringify(plugins)).toString('hex'), plugins});
      }
      if (action==='submit') {
        const ip = String(req.headers['x-forwarded-for']||'unknown').split(',')[0].trim();
        const source=digest('figcn-plugins:'+ip).toString('hex');
        const [known] = await sql`SELECT state FROM figcn_plugins WHERE id=${pluginID}`;
        if (known) return res.json({id:pluginID,state:known.state,duplicate:true});
        const rows = await sql`INSERT INTO figcn_plugins(id,source)
          SELECT ${pluginID},${source} WHERE (SELECT count(*) FROM figcn_plugins
            WHERE source=${source} AND created > now()-interval '1 hour') < 15
          ON CONFLICT DO NOTHING RETURNING id`;
        if (!rows.length) {
          const [other] = await sql`SELECT state FROM figcn_plugins WHERE id=${pluginID}`;
          if (other) return res.json({id:pluginID,state:other.state,duplicate:true});
          return error(429,'本小时提交次数已达上限，请稍后再试');
        }
        return res.json({id:pluginID,state:'pending',duplicate:false});
      }
      if (action==='list') return res.json(await sql`SELECT id,state,record,revision FROM figcn_plugins
        ORDER BY (state='pending') DESC, (state='published') DESC, updated DESC`);
      if (!idOK(id) || !Number.isSafeInteger(revision) || revision < 0) return error(400,'编号或版本无效');
      const state = {publish:'published',withdraw:'withdrawn',reject:'rejected',reopen:'pending'}[action];
      if (typeof state!=='string') return error(400,'未知操作');
      const clean=entry(record);
      if (action==='publish' && !clean) return error(400,'请检查名称、作者、简介和中文关键词');
      const changed = await sql`WITH previous AS (SELECT id,revision,state,record FROM figcn_plugins WHERE id=${id} AND state='published'),
        changed AS (UPDATE figcn_plugins SET state=${state},
        record=coalesce(${clean && action==='publish' ? JSON.stringify(clean) : null}::jsonb,record),
        revision=revision+1, updated=now() WHERE id=${id} AND revision=${revision}
        AND ( (${state}='published' AND state IN ('pending','published'))
           OR (${state}='withdrawn' AND state='published')
           OR (${state}='rejected' AND state='pending')
           OR (${state}='pending' AND state IN ('withdrawn','rejected')) )
        RETURNING id,revision,state,record)
        , logged AS (INSERT INTO figcn_plugin_history(id,revision,state,record)
          SELECT * FROM previous WHERE EXISTS (SELECT 1 FROM changed)
          UNION ALL SELECT id,revision,state,CASE WHEN state='published' THEN record END
            FROM changed WHERE state IN ('published','withdrawn')
          ON CONFLICT DO NOTHING)
        SELECT revision FROM changed`;
      if (!changed.length) return error(409,'词条状态已变化，请刷新后重试');
      return res.json({ok:true,revision:changed[0].revision});
    } catch { return error(503,'插件词典暂时不可用，请稍后重试'); }
  };
}
