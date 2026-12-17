import { createHash } from 'node:crypto';
import { readBellaCardArtCredentials } from '../../../config/momentDailyPush.js';
import { evaluateEgressGate, type EgressDbLike } from '../../../kernel/egress/index.js';
import { createBellaSeedreamRenderer, readRaster, type InfographicRenderer, type RasterImage } from '../infographics/renderer.js';
import { meetingJoin, revision, sourceType, visible } from './sources.js';
import type { MomentKind } from './types.js';

export const SONG_CARD_ART_STYLE =
  '宋代院体小景，绢本设色，细笔勾勒，低饱和石青、赭石与温润米白。横幅三比二，物象主次分明，画面通透留白。人物仅作远景小小身影或背影，不刻画面目与服饰细节；无文字、题跋、印章字样、水印或边框。';

const CJK_SUPP_MAP: Readonly<Record<string, string>> = Object.freeze({
  '⺂': '乛', '⺇': '几', '⺞': '歹', '⺟': '母', '⺠': '民', '⺡': '氵', '⺰': '纟',
  '⻁': '虎', '⻄': '西', '⻅': '见', '⻆': '角', '⻈': '讠', '⻉': '贝', '⻋': '车',
  '⻓': '长', '⻔': '门', '⻘': '青', '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食',
  '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻨': '麦', '⻩': '黄',
  '⻬': '齐', '⻮': '齿', '⻰': '龙',
});

function normalizeContent(text: string): string {
  return text.replace(/[\u2e80-\u2fdf]/gu, (ch) => CJK_SUPP_MAP[ch] ?? ch).normalize('NFKC');
}

type MotifRule = {
  match: RegExp;
  subjects: readonly [string, string];
};

/**
 * 脱敏内容语义 → 宋代器物/园林/山水意象映射。
 * 只根据语义关系选纯中文古典画意，原句中的任何机构名、人名、数字与专名绝不进入生图提示词。
 */
const MOTIF_RULES: readonly MotifRule[] = [
  {
    // 账本、证伪、对账、利润桥、测算、恒等式、拐点、缩表
    match: /证伪|对账|账本|拐点|增速|占比|利润|收益|成本|现金流|缩表|利率|利差|恒等式|测算/u,
    subjects: [
      '书斋乌木长案上一架精密黄铜天平与一册麻绳封缄的线装算册，旁置一尊滴水铜壶漏刻，窗外礁石边江潮正折向回流',
      '临窗书案上一册摊开的素绢算谱与一枚青铜权衡砝码，旁设更漏铜壶，窗外远江水势在沙洲处平稳转折',
    ],
  },
  {
    // 门户、入口、前台、接口、纽带、生态连接
    match: /入口|前台|门户|接口|纽带|连接|打通|嵌入|闭环|中台|生态/u,
    subjects: [
      '一道半启的宋式月洞门与木格花窗，门前青石案置一枚温润青玉方牌，透过洞门可见门后曲水小桥、修竹回廊层层相通',
      '江南园林敞轩的木格洞门徐徐推开，近处案头一枚白玉佩扣，门外石桥连着层叠水榭与远山烟树',
    ],
  },
  {
    // 责任边界、执行与终点、合规红线、授权、风控止损
    match: /责任|边界|终点|红线|底线|合规|授权|越界|容忍|不接受|风控|止损|追偿/u,
    subjects: [
      '素雅木案上一具精巧的木制水运浑仪齿轮，一旁端正镇着一方青田石印与朱砂印泥盒、乌木界尺界线分明',
      '书房长案左置一具木构齿轮司南，右置一方温润石印与铜镇尺，一动一静界限井然，松枝清影斜映素绢',
    ],
  },
  {
    // 大模型、算力、放大、工具、算法、智能体
    match: /大模型|模型|算力|智能体|放大|忠实|工具|上下文|算法|硅基/u,
    subjects: [
      '临窗画案上一面澄澈古铜圆镜与一架紫檀算盘并置，铜镜将窗外一枝劲竹与天光清晰映照放大，笔砚整洁',
      '明净书斋案头一盏青瓷油灯照亮一面透光古铜镜与竹制筹策，镜中清晰映出窗外山石脉络，层次分明',
    ],
  },
  {
    // 青年、世界、远航、出海、跨境、正式启程上线
    match: /见世界|世界|出海|跨境|境外|留学|青年|启航|远行|正式上线/u,
    subjects: [
      '开阔江海交汇处，一叶风帆初张的轻舟正驶离青石埠头，岸畔老柳抽出新绿嫩枝，远方层叠青峦与辽阔水天相接',
      '江口石岸边一艘白帆小舟解缆起行，近岸春树新叶舒展，前路江面渐次开阔直通远方云海青峰',
    ],
  },
  {
    // 家园、居住、树旁陪伴、房屋全周期、租赁安居
    match: /家庭树|在树旁|不抢戏|房屋|居住|家园|租赁|小区|安居|物业|养老/u,
    subjects: [
      '静谧江南院落中央一株枝叶繁茂的老桂树，青瓦屋檐安稳舒展，树根旁青石阶上安放一盏温润小石灯',
      '白墙黛瓦的小院内一棵苍翠大树亭亭如盖，树下竹榻与青石小灯静静相伴，苔痕温润',
    ],
  },
  {
    // 慢酿、酒庄、沉淀、长期主义、资产累积
    match: /酒庄|不是农场|不用急|沉淀|累积|长期|复利|定投|耐心|深耕/u,
    subjects: [
      '竹林掩映的旧酒坊木檐下，几只泥封陶瓮静置青石台上，瓮旁一枝秋桂初绽，山泉细流缓缓汇入石槽',
      '静谧山居檐下陈列三两只封泥古陶坛，坛畔青苔微润、金桂飘落，细水长流注入青石水钵',
    ],
  },
  {
    // 登顶、山海、时机窗口、破局突围、战役对标
    match: /登顶|山海|坚持了|时机窗口|突围|破局|反超|对标|主战场|拐弯/u,
    subjects: [
      '云雾初开的层峦山隘间，一条青石磴道蜿蜒通向豁然开朗的峰顶亭台，两峰之间一束天光破云直照山脊',
      '苍翠群峰的峡口云气散开，石阶小径一路攀上高处孤亭，远方江山旷远、视野顿开',
    ],
  },
  {
    // 签约、盟约、协作、合作、伙伴、携手、新起点
    match: /签约|盟约|契约|合作|协作|伙伴|携手|达成一致|共赢|双赢|双方|新起点|新的起点|拿下的这一城/u,
    subjects: [
      '敞轩乌木案上一卷盖有朱红方印的素绢盟书，旁置两盏热气微升的青瓷茶瓯与一枝并蒂翠竹，窗外青峦如洗',
      '江南水榭长案上摊开一幅合璧玉玦与朱印卷轴，案头双盏龙泉青瓷清茶相对，门外石桥连通两岸修竹',
    ],
  },
  {
    // 旅居、样板城市、康养、山水目的地
    match: /旅居|样板城市|康养|民宿|景区|山水|古城|小镇|度假/u,
    subjects: [
      '层叠青绿山水环抱的江南石桥渡口，白墙黛瓦的临水亭台错落有致，小径通往竹林深处一盏温暖檐灯',
      '云气微敛的远山脚下，一处清幽青石院落临溪而建，廊下竹椅清茶，远处群峰层叠如画',
    ],
  },
  {
    // 分歧、争议、反对、各执一词、复盘裁判
    match: /分歧|争议|反对|不同意|争执|复盘|对立|两派|各执一词|裁判/u,
    subjects: [
      '素雅长案上一副对弈未终的楸木棋局，黑白玉子在棋盘中腹势均力敌，旁置一盏未凉青瓷茶，留白待解',
      '临水凉亭内一张石桌分置两卷不同走向的山水手卷，一旁古铜沙漏细沙徐落，窗外双峰隔江相望',
    ],
  },
  {
    // 权益、优惠、产品打磨、体验口碑、留存复购
    match: /权益|优惠|参与意愿|产品|迭代|打磨|体验|口碑|留存|复购|痛点|卖点/u,
    subjects: [
      '木作雅室案头一只初成釉色的汝窑天青瓷盏，旁置细竹修坯刀与一盏温润素纱灯，器形端庄凝练',
      '书斋窗下青石台上一只温润白瓷茶壶正经细笔描金，旁摆朱砂砚与竹笔架，匠心静气跃然素绢',
    ],
  },
  {
    // 组织、团队、人才、激励、协同、共识
    match: /团队|组织|人才|激励|分佣|培养|协同|共识|梯队/u,
    subjects: [
      '松林石阶旁一架错落有序的宋式水车与竹槽引水入田，清流分渠而行却同归碧潭，远山松柏苍翠',
      '江南书院庭院中数株修竹并立成林，青石廊道串联起南北两轩，廊下几盏素灯次第点亮',
    ],
  },
  {
    // 试点、聚焦、布局、节奏、干明白
    match: /试点|聚焦|布局|节奏|优先级|主线|干明白|先小后大/u,
    subjects: [
      '案头一幅展开的青绿山川舆图，图上关键隘口轻镇三枚温润白玉棋子，旁置铜尺与端砚，脉络朗然',
      '木案上几枚白玉棋子沿一隅稳稳落定，其余半盘留白从容，旁置一枝清瘦墨梅与青瓷水盂',
    ],
  },
  {
    // 诊断、骨架、结构建模、图谱、先后取舍
    match: /诊断|骨架|能力树|图谱|建模|结构|先.{1,18}再|取舍|次序|归纳|演绎/u,
    subjects: [
      '木作画案上一幅墨线严谨的宋式斗拱营造结构草图，旁置墨斗、曲尺与青瓷镇纸，木构卯榫咬合清晰',
      '长案上摊开一卷山水脉络舆图草稿，旁放竹尺、圆规与一方端砚，主干支脉条理分明',
    ],
  },
  {
    // 田野实践、捉螃蟹、落地履约
    match: /螃蟹|运气|落地|履约|实操|现场|一线|田野/u,
    subjects: [
      '退潮后的清浅溪滩卵石间，一只竹编鱼篓搁在湿润溪石上，清澈浅水绕石流淌，岸边芦苇轻摇',
      '清澈山溪浅滩上，青石板桥稳稳横跨两岸，水底卵石历历可见，竹篓静置桥头石阶',
    ],
  },
  {
    // 宠物、厨神、文旅、市井消费烟火
    match: /宠物|厨神|美食|文旅|街区|小店|商超|烟火|消费券/u,
    subjects: [
      '雨后初晴的江南青石街巷檐角，一盏暖黄素纸灯笼微漾，石阶旁一只狸花猫卧在青瓷花钵边',
      '临水市河小桥畔，木楼檐下悬着素雅纸灯，桥头石栏旁茶灶微温、花木扶疏',
    ],
  },
  {
    // 时间留白、日程倾听、共读交流
    match: /分钟|留给|共读|倾听|交流|停顿|沉默|茶|笑声/u,
    subjects: [
      '敞轩木格窗下一张素净长案，两盏温热青瓷茶瓯相对而置，壶边一缕轻烟缓升，窗外竹影安然',
      '书斋窗前茶席清简，白瓷茶盏与一卷翻开的旧书并列，落花轻停案角，气息宁静',
    ],
  },
];

const KIND_FALLBACKS: Readonly<Record<MomentKind, readonly [string, string]>> = {
  glimmer: [
    '江南旧书房木格窗下，一片金黄银杏叶静静落在有一束暖光的长案中央，砚池水波微敛',
    '青砖庭院廊下，雨滴刚停在芭蕉叶尖，石桌上一方青瓷水盂映出天光云影',
  ],
  letter: [
    '案头素纸折成一封未拆的书函，青瓷胆瓶斜插一枝初绽白梅，窗外远山暮色温润',
    '木案上一封麻绳轻束的素笺与一枚竹雕书签，窗外江天雁影远去，留白深远',
  ],
  echo: [
    '隔岸两叠青黛远山，一叶小舟划过之后，澄澈江面正徐徐荡开两道同心水纹',
    '空谷溪潭之上，一枚松果落水漾开层层清波，两岸峭壁松影与水中倒影虚实相映',
  ],
  highlight: [
    '春雨初霁，苍劲老枝抽出的第一枚嫩绿新芽沾着晶莹水珠，一只绣眼鸟轻停枝头，远山如洗',
    '石坪楸木棋盘上一枚黑玉棋子刚落定关键一隅，旁映新篁翠影，格局豁然生动',
  ],
};

const KIND_FRAMING: Readonly<Record<MomentKind, string>> = {
  glimmer: '近景特写构图，视线聚焦细微物象，光影柔和克制',
  letter: '案头近景与窗外远景遥相呼应，带有跨时空的静谧留白',
  echo: '一近一远、虚实对照的双层构图，耐人寻味',
  highlight: '焦点清晰凝练，带有破局初萌的清朗生机',
};

const LIGHT_MOODS: readonly string[] = [
  '清朗晨光斜照',
  '天光澄明清透',
  '午后暖金微光',
  '薄雾初散水气清润',
  '清透斜阳映照',
  '微风轻拂光影柔和',
];

const CUSTOM_SCENE_FORBIDDEN =
  /[A-Za-z0-9]|公司|集团|银行|学校|小学|大学|机构|密码|网址|电话|姓名|人物|人影|女子|男子|老人|孩童|文字|题跋|落款|书法|字样|水印|肖像|合影|合同|署名/u;

export function sanitizeCustomCardScene(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || /\p{C}/u.test(raw)) return null;
  const text = raw
    .replace(/[\u2e80-\u2fdf]/gu, (ch) => CJK_SUPP_MAP[ch] ?? ch)
    .trim()
    .replace(/[。！？]+$/u, '');
  const len = Array.from(text).length;
  if (len < 12 || len > 80) return null;
  if (!/^[\p{Unified_Ideograph}，。！？、：；“”「」『』…—]+$/u.test(text)) return null;
  if (CUSTOM_SCENE_FORBIDDEN.test(text)) return null;
  return text;
}

export interface MomentSceneInput {
  kind: MomentKind;
  title: string;
  quote: string;
  body: string;
  customScene?: string | null;
}

export function composeMomentCardScene(input: MomentSceneInput): string {
  const framing = KIND_FRAMING[input.kind];
  const custom = sanitizeCustomCardScene(input.customScene);
  if (custom) {
    const prompt = `${custom}。${framing}。`;
    if (/[A-Za-z0-9]/u.test(prompt)) {
      throw new Error('单卡画意包含非纯中文字符，已拦截');
    }
    return prompt;
  }

  const combined = normalizeContent(`${input.quote} ${input.title} ${input.body}`);
  const hash = createHash('sha256').update(combined).digest();
  const variant = hash[0] % 2;
  const mood = LIGHT_MOODS[hash[1] % LIGHT_MOODS.length];

  const matched = MOTIF_RULES.find((rule) => rule.match.test(combined));
  const subject = matched ? matched.subjects[variant] : KIND_FALLBACKS[input.kind][variant];
  const prompt = `${subject}。${framing}，${mood}。`;

  // 硬护栏：确保提示词绝不夹带任何拉丁字母、阿拉伯数字或敏感标识符
  if (/[A-Za-z0-9]/u.test(prompt)) {
    throw new Error('单卡画意包含非纯中文字符，已拦截');
  }
  return prompt;
}

export function configuredMomentCardRenderer(): InfographicRenderer | null {
  const creds = readBellaCardArtCredentials();
  if (!creds.cardArtEnabled || !creds.apiKey) return null;
  return createBellaSeedreamRenderer(creds.model, creds.apiKey, creds.baseUrl);
}

const REMOTE_DESTINATION = 'https://bella-openapi.ke.com/v1/images/generations';
/** 能直连 Bella 网关的节点。本机（local-mac）连不上 Bella，不在其列，也不领出图任务。 */
export const BELLA_WORKERS = ['volcano-beijing', 'cloud-worker-14', 'laptop-worker'] as const;

/**
 * 通过数据库远程出图队列（content_infographic_jobs）交给任一能连 Bella 的在线节点调用 Bella Seedream 出图（不指定节点），
 * 解决本机（如海外节点）无法直连内网/大陆 Bella 网关的问题。
 */
export function createRemoteQueueMomentRenderer(
  db: EgressDbLike,
  opts: { workspaceId: string; momentId: string; actorId: string; timeoutMs?: number; pollIntervalMs?: number },
): InfographicRenderer {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const pollMs = opts.pollIntervalMs ?? 1_500;
  return {
    destination: REMOTE_DESTINATION,
    async render(instructions: string, prompt: string): Promise<RasterImage> {
      const inputHash = createHash('sha256')
        .update(JSON.stringify({ task: 'moment-card-art-v1', instructions, prompt }))
        .digest('hex');

      const cached = await db.query(
        `SELECT output FROM content_model_job_cache
          WHERE workspace_id = $1::uuid AND job = 'infographic' AND input_hash = $2
          LIMIT 1`,
        [opts.workspaceId, inputHash],
      );
      if (cached.rows[0]?.output) {
        return readRaster(JSON.parse(String(cached.rows[0].output)));
      }

      const active = await db.query(
        `SELECT id::text AS id FROM content_infographic_jobs
          WHERE workspace_id = $1::uuid AND input_hash = $2 AND status IN ('queued', 'running')
          ORDER BY created_at DESC LIMIT 1`,
        [opts.workspaceId, inputHash],
      );
      let jobId: string;
      if (active.rows[0]?.id) {
        jobId = String(active.rows[0].id);
      } else {
        const inserted = await db.query(
          `INSERT INTO content_infographic_jobs (
             workspace_id, line_key, actor_id, input_hash, revision, destination,
             system_prompt, user_prompt, status, target_worker, preferred_worker
           ) VALUES ($1::uuid, $2, $3, $4, 'moment-card-art-v1', $5, $6, $7, 'queued', NULL, NULL)
           RETURNING id::text AS id`,
          [
            opts.workspaceId,
            `moment:${opts.momentId}`,
            opts.actorId,
            inputHash,
            REMOTE_DESTINATION,
            instructions,
            prompt,
          ],
        );
        jobId = String(inserted.rows[0].id);
      }

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        const poll = await db.query(
          `SELECT status, error_message FROM content_infographic_jobs
            WHERE workspace_id = $1::uuid AND id = $2::uuid`,
          [opts.workspaceId, jobId],
        );
        const st = poll.rows[0]?.status as string | undefined;
        if (st === 'succeeded') {
          const out = await db.query(
            `SELECT output FROM content_model_job_cache
              WHERE workspace_id = $1::uuid AND job = 'infographic' AND input_hash = $2
              LIMIT 1`,
            [opts.workspaceId, inputHash],
          );
          if (!out.rows[0]?.output) throw new Error('远程单卡出图已完成但缓存缺失');
          return readRaster(JSON.parse(String(out.rows[0].output)));
        }
        if (st === 'failed') {
          throw new Error(String(poll.rows[0]?.error_message || '远程单卡出图失败'));
        }
      }
      throw new Error('等待远程节点生成信笺配画超时');
    },
  };
}

export interface EnsureMomentCardArtOptions extends MomentSceneInput {
  workspaceId: string;
  momentId: string;
  sourceRevision: string;
  actorId?: string | null;
  renderer?: InfographicRenderer | null;
}

export interface MomentCardArtResult {
  mimeType: 'image/png' | 'image/jpeg';
  imageData: Buffer;
  scenePrompt: string;
  cached: boolean;
}

export async function ensureMomentCardArt(
  db: EgressDbLike,
  opts: EnsureMomentCardArtOptions,
): Promise<MomentCardArtResult | null> {
  const existing = await db.query(
    `SELECT mime_type, image_data, scene_prompt
       FROM cl_moment_card_art
      WHERE workspace_id = $1::uuid AND moment_id = $2::uuid AND source_revision = $3
      LIMIT 1`,
    [opts.workspaceId, opts.momentId, opts.sourceRevision],
  );
  const row = existing.rows[0] as
    | { mime_type: 'image/png' | 'image/jpeg'; image_data: Buffer; scene_prompt: string }
    | undefined;
  const custom = sanitizeCustomCardScene(opts.customScene);
  if (row?.image_data && (!custom || row.scene_prompt.includes(custom))) {
    return {
      mimeType: row.mime_type,
      imageData: row.image_data,
      scenePrompt: row.scene_prompt,
      cached: true,
    };
  }

  const actor = (opts.actorId ?? 'system:moment-card-art').trim() || 'system:moment-card-art';
  let renderer = opts.renderer;
  if (renderer === undefined) {
    const remoteReady = await db
      .query(
        `SELECT to_regclass('content_infographic_jobs') IS NOT NULL
            AND to_regclass('content_model_job_cache') IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM dispatch_workers
               WHERE workspace_id = $1::uuid
                 AND worker IN (${BELLA_WORKERS.map((w) => `'${w}'`).join(', ')})
                 AND 'infographic' = ANY(features)
                 AND heartbeat > now() - interval '90 seconds'
            ) AS ready`,
        [opts.workspaceId],
      )
      .then((r) => Boolean(r.rows[0]?.ready))
      .catch(() => false);
    renderer = remoteReady
      ? createRemoteQueueMomentRenderer(db, {
          workspaceId: opts.workspaceId,
          momentId: opts.momentId,
          actorId: actor,
        })
      : configuredMomentCardRenderer();
  }
  if (!renderer) return null;

  const scenePrompt = composeMomentCardScene(opts);
  const gate = await evaluateEgressGate(db, {
    workspaceId: opts.workspaceId,
    channel: 'infographic',
    destination: renderer.destination,
    items: [{ id: `moment-card-art/${opts.momentId}`, confidentiality: 'public' }],
    payloadSummary: JSON.stringify({
      style: SONG_CARD_ART_STYLE,
      scenePrompt,
      response_format: 'b64_json',
    }),
    actorId: actor,
    humanConfirmed: true,
    confirmedBy: actor,
  });
  if (!gate.allowed || !gate.auditId) return null;

  const raster = await renderer.render(SONG_CARD_ART_STYLE, scenePrompt);
  const imageData = Buffer.from(raster.data, 'base64');

  await db.query(
    `INSERT INTO cl_moment_card_art (workspace_id, moment_id, source_revision, scene_prompt, mime_type, image_data, created_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, now())
     ON CONFLICT (workspace_id, moment_id) DO UPDATE SET
       source_revision = EXCLUDED.source_revision,
       scene_prompt = EXCLUDED.scene_prompt,
       mime_type = EXCLUDED.mime_type,
       image_data = EXCLUDED.image_data,
       created_at = now()`,
    [opts.workspaceId, opts.momentId, opts.sourceRevision, scenePrompt, raster.mimeType, imageData],
  );

  return {
    mimeType: raster.mimeType,
    imageData,
    scenePrompt,
    cached: false,
  };
}

/** 按查询各自提交的工作区连接：远程出图任务必须先提交，别的节点才看得见。 */
export type MomentArtTx = <T>(workspaceId: string, fn: (db: EgressDbLike) => Promise<T>) => Promise<T>;

/**
 * 给当前展示中的信笺逐张补画。同时最多 concurrency 张在画；同一张连续失败 2 次，本进程内不再重试。
 * 只在有远程 Bella 节点在线时排队，不走本机直连。
 */
export function startMomentCardArtBackfill(opts: {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
  tx: MomentArtTx;
  log?: (msg: string) => void;
  concurrency?: number;
  idleMs?: number;
}) {
  const log = opts.log ?? console.log;
  const concurrency = opts.concurrency ?? 3;
  const idleMs = opts.idleMs ?? 5 * 60_000;
  const failures = new Map<string, number>();
  let active = true;
  let wake: (() => void) | undefined;
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
    wake = () => { clearTimeout(t); resolve(); };
  });

  async function pending(): Promise<Array<{ ws: string; id: string; rev: string; kind: MomentKind; title: string; quote: string; body: string; artScene: string | null }>> {
    const { rows: wss } = await opts.query('SELECT id::text FROM workspaces ORDER BY id');
    const out: Array<{ ws: string; id: string; rev: string; kind: MomentKind; title: string; quote: string; body: string; artScene: string | null }> = [];
    for (const { id: ws } of wss) {
      const rows = await opts.tx(ws, async (db) => (await db.query(
        `SELECT c.id::text, c.source_revision AS rev, c.kind, c.title, c.quote, c.body, c.art_scene AS "artScene"
           FROM cl_moments c
           JOIN assets a ON a.workspace_id = c.workspace_id AND a.id = c.source_id
           ${meetingJoin}
          WHERE c.workspace_id = $1 AND c.kind IS NOT NULL AND c.title IS NOT NULL AND ${visible}
            AND c.source_type = ${sourceType} AND c.source_revision = ${revision}
            AND NOT EXISTS (SELECT 1 FROM cl_moment_card_art x
              WHERE x.workspace_id = c.workspace_id AND x.moment_id = c.id AND x.source_revision = c.source_revision
                AND (c.art_scene IS NULL OR strpos(x.scene_prompt, rtrim(c.art_scene, '。！？')) > 0))
          ORDER BY c.created_at DESC LIMIT 50`,
        [ws],
      )).rows);
      for (const r of rows) if ((failures.get(r.id) ?? 0) < 2) out.push({ ws, ...r });
    }
    return out;
  }

  async function drawOne(card: Awaited<ReturnType<typeof pending>>[number]) {
    // 每条查询单独提交（见 MomentArtTx）。
    const db: EgressDbLike = { query: (sql: string, params?: unknown[]) => opts.tx(card.ws, (d) => d.query(sql, params)) } as EgressDbLike;
    try {
      const art = await ensureMomentCardArt(db, {
        workspaceId: card.ws, momentId: card.id, sourceRevision: card.rev,
        kind: card.kind, title: card.title, quote: card.quote, body: card.body,
        customScene: card.artScene,
        actorId: 'system:moment-card-art-backfill',
      });
      if (!art) throw Error('no-renderer');
      failures.delete(card.id);
      return true;
    } catch (error) {
      failures.set(card.id, (failures.get(card.id) ?? 0) + 1);
      log('[moment-card-art] 单卡配画失败，稍后重试：' + String((error as Error)?.message ?? error).slice(0, 60));
      return false;
    }
  }

  const loop = (async () => {
    while (active) {
      let drawn = 0;
      try {
        const queue = await pending();
        if (!queue.length) { await sleep(idleMs); continue; }
        const ready = await opts.query(
          `SELECT EXISTS (SELECT 1 FROM dispatch_workers WHERE worker = ANY($1::text[])
             AND 'infographic' = ANY(features) AND heartbeat > now() - interval '90 seconds') AS ok`,
          [BELLA_WORKERS],
        );
        if (!ready.rows[0]?.ok) { log('[moment-card-art] 没有在线的 Bella 出图节点，稍后再试'); await sleep(idleMs); continue; }
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
          while (active && next < queue.length) {
            if (await drawOne(queue[next++])) drawn++;
          }
        }));
        if (drawn) log(`[moment-card-art] 本轮补画 ${drawn} 张`);
        if (!drawn) await sleep(idleMs);
      } catch {
        log('[moment-card-art] 读取待画信笺失败，稍后重试');
        await sleep(idleMs);
      }
    }
  })();

  return {
    async stop() {
      active = false;
      wake?.();
      await loop.catch(() => undefined);
    },
  };
}
