import type { OrcaFailure } from '../../../extension/shared/orca'
import type { AskErrorCode, ControlErrorCode } from './errors'
import type { SessionPhase } from './session'
import type { ShortcutsErrorCode } from './shortcuts'

/**
 * Every text that the user reads is here, in Chinese, in plain words.
 * The command files only pick from this file.
 */

export interface Message {
  title: string
  detail: string
}

export const ASK_ERROR_TEXTS: Record<AskErrorCode, Message> = {
  'empty': { title: '还没有写问题', detail: '先打一句话再回车。' },
  'too-long': { title: '问题太长了', detail: '请把问题缩短一些再问。' },
  'no-token': { title: '读不到 AIRI 的频道设置', detail: '夏目没能读到 AIRI 的频道设置，这句话没有发出去。退出 AIRI 再打开后再问。' },
  'bad-token': { title: 'AIRI 不认夏目的令牌', detail: '夏目连 AIRI 时被拒绝了，这句话没有发出去。退出 AIRI 再打开后再问。' },
  'unsupported-config': { title: '连不上这种设置', detail: '夏目只连本机的普通连接（不带加密）。AIRI 的频道设置不是这样的，请改回默认。' },
  'not-running': { title: '夏目没有在运行', detail: '没能连上夏目，这句话没有发出去。请打开 AIRI，并确认夏目的扩展已经启用。' },
  'denied': { title: '没有权限连夏目', detail: '控制口只允许本机当前用户连接，这次被拒绝了，这句话没有发出去。' },
  'no-reply': { title: '夏目没有回应', detail: '夏目没有在时间内回应，这句话多半没有发出去。先到 AIRI 的聊天记录里看一眼，需要的话再问一次。' },
  'update-extension': { title: '要更新夏目扩展', detail: '装着的夏目扩展比 Raycast 这边旧，收不了这句话，所以没有发出去。把两边装成同一个版本后再问。' },
  'update-raycast': { title: '要更新 Raycast 扩展', detail: 'Raycast 这边的扩展比装着的夏目扩展旧，看不懂她的回应。把两边装成同一个版本后再问。' },
  'restarted': { title: '夏目刚刚重启了', detail: '夏目停下或重启时这句话还没发出去，所以没有发。等她回来再问一次。' },
  'auth-timeout': { title: 'AIRI 没有回应认证', detail: 'AIRI 在运行，但迟迟没有回应。可能还在启动，稍等一会儿再问一次。' },
  'not-ready': { title: 'AIRI 还没准备好', detail: 'AIRI 已经打开，但聊天还没就绪（模型或会话还在加载）。这句话没有发出去，等它加载完再问一次。' },
  'no-model': { title: 'AIRI 还没选大模型', detail: '现在这个聊天没有可用的大模型，问了也不会有回答，所以这句话没有发出去。到 AIRI 里给当前角色选好模型再问。' },
  'no-session': { title: 'AIRI 没有选中的聊天', detail: '问了也不会有回答，所以这句话没有发出去。到 AIRI 的聊天窗里选一个聊天再问。' },
  'airi-failed': { title: 'AIRI 那边出错了', detail: '问题已经发出，但 AIRI 没有给出回答。到 AIRI 的聊天窗看一眼；不会自动再发。' },
  'busy': { title: '排队的问题太多了', detail: '前面已经排了好几句，这一句没有排上，没有发出去。等前面的答完再问。' },
  'no-answer': { title: '没有收到回答', detail: '等了 90 秒，AIRI 没有回答。这句话已经发出，不会自动再发；到 AIRI 的聊天记录里看一眼，需要的话可以手动再问一次。' },
  'empty-answer': { title: 'AIRI 答完了，但没有内容', detail: '这一轮已经结束，没有可显示的回答。不会自动再发；需要的话可以手动再问一次。' },
  'connection-lost': { title: '连接断了', detail: '问题已经发出，但回答还没收到连接就断了。不会自动再发；到 AIRI 的聊天记录里看一眼，需要的话可以手动再问一次。' },
  'server-error': { title: 'AIRI 返回了错误', detail: '问题没有得到回答。不会自动再发；到 AIRI 的聊天记录里看一眼，需要的话可以手动再问一次。' },
  'frame-too-large': { title: '回答太大了', detail: '回答超过了这个扩展能接收的大小。请到 AIRI 的聊天记录里看完整的回答。' },
  'aborted': { title: '已取消', detail: '已经不再等回答。' },
}

/** What to add when the question may be out already: the user must know that it was not sent twice. */
export const AFTER_SEND_NOTE = '提醒：这一句已经发给了 AIRI，扩展不会自动重发。'

export function describeAskError(code: AskErrorCode): Message {
  return ASK_ERROR_TEXTS[code]
}

export const QUEUED_TEXT = '上一句还在等回答，排队中…'

export const PHASE_TEXTS: Record<SessionPhase, string> = {
  'opening-airi': 'AIRI 没开着，正在打开…',
  'connecting': '正在把问题交给夏目…',
  'queued': QUEUED_TEXT,
  'waiting-ready': '等 AIRI 准备好（冷启动时要几秒）…',
  'waiting-answer': '问题已发出，正在等夏目回答…离开只能停止等待，不能撤回问题。',
  'receiving': '正在收回答…离开只能停止等待，不能撤回问题。',
}

export const CONTROL_ERROR_TEXTS: Record<ControlErrorCode, Message> = {
  'not-running': { title: '夏目没在运行', detail: '连不上夏目的控制口。请先打开 AIRI，并确认夏目的扩展已经启用。' },
  'denied': { title: '没有权限连夏目', detail: '控制口只允许本机当前用户连接，这次被拒绝了。' },
  'no-reply': { title: '夏目没有回应', detail: '夏目没有在时间内回应，这条命令可能没有生效。' },
  'rejected': { title: '夏目没有接受这条命令', detail: '夏目的扩展拒绝了这条命令。' },
  'bad-input': { title: '这条命令不能发', detail: '内容为空或太长。' },
  'too-large': { title: '这条命令太长了', detail: '请缩短后再试。' },
  'bad-reply': { title: '夏目的回应看不懂', detail: '夏目返回了意料之外的内容。' },
}

export const CONTROL_OK_TEXTS = {
  show: '夏目出来了',
  hide: '夏目藏起来了',
  home: '夏目回家了',
  quietOn: '夏目安静了：留在原地，不出声、没反应',
  quietOff: '夏目恢复了',
  say: '夏目说了一句',
  settings: '夏目的设置开了',
} as const

/** A `show` that was taken while something still hides her. */
export const CONTROL_BLOCKED_TEXTS = {
  dnd: '勿扰开着，夏目先藏着；关掉勿扰她就出来',
  meeting: '开会中，夏目先藏着；会开完她就出来',
} as const

/** A `say` that did nothing because of what the user chose. It is not an error. */
export const CONTROL_SILENT_TEXTS = {
  hidden: '夏目现在藏着，这句没说',
  quiet: '夏目现在安静着，这句没说',
} as const

export const SCALE_TEXTS = {
  bigger: (percent: number) => `夏目变大了（${percent}%）`,
  smaller: (percent: number) => `夏目变小了（${percent}%）`,
  atMax: '夏目已经是最大了',
  atMin: '夏目已经是最小了',
} as const

export const SHORTCUT_ERROR_TEXTS: Record<ShortcutsErrorCode, Message> = {
  'list-failed': { title: '读不到快捷指令列表', detail: '请确认「快捷指令」App 可以正常打开。' },
  'run-failed': { title: '快捷指令没能运行', detail: '快捷指令运行时出错了，请到「快捷指令」App 里看看。' },
  'bad-name': { title: '这个名字不能运行', detail: '名字为空、太长，或以减号开头。请先在「快捷指令」App 里改个名字。' },
  'timeout': { title: '快捷指令运行太久', detail: '超过 5 分钟还没有结束，已经停止等待。' },
}

export const SHORTCUT_TEXTS = {
  searchPlaceholder: '搜索快捷指令',
  empty: '没有找到快捷指令',
  running: (name: string) => `正在运行：${name}`,
  done: (name: string) => `已运行：${name}`,
  runAction: '运行',
  title: '快捷指令',
} as const

export const ASK_TEXTS = {
  screenTitle: '问夏目',
  hintTitle: '想问夏目什么？',
  hintDetail: '直接打字，回车就发给夏目，回答会显示在这里。',
  itemSubtitle: '回车发给夏目',
  submit: '问夏目',
  youHeading: '你问',
  natsumeHeading: '夏目答',
  copy: '复制回答',
  copyReceived: '复制已收到的内容',
  unconfirmed: '已收到这些内容，还不能确认夏目是否答完。',
  edit: '修改问题',
  askAgain: '再问一句',
  resend: '重新问一次',
  cancel: '取消',
  openAiri: '打开 AIRI',
  openAiriFailed: '没能打开 AIRI',
  openAiriFailedDetail: '请自己从 Launchpad 或「应用程序」里打开 AIRI。',
} as const

export const BOARD_ERROR_TEXTS: Record<OrcaFailure, string> = {
  'no-command': '找不到 orca 命令',
  'not-paired': '这台 Mac 还没和那台服务器配对',
  'no-bot': '那边没有这个机器人',
  'unreachable': '连不上',
  'timeout': '超过 15 秒没有回应',
  'bad-reply': '返回的内容看不懂',
}

export const BOARD_TEXTS = {
  noTargets: '还没填机器人',
  noTargetsHint: '打开「夏目设置」，在「桌面陪伴 › 后台的事」里填「机器人名@服务器名」。',
  loading: '正在读待办…',
  searchPlaceholder: '搜事项',
  needs: (count: number) => `要你定 ${count} 件`,
  needsUnknown: (count: number) => `要你定 至少 ${count} 件（有没读到的）`,
  noNeeds: '没有要你定的',
  inProgress: '进行中',
  waiting: '等待',
  doneToday: '今天做完的',
  failed: '没读到',
  cut: '事项太多，只列了前面一部分。',
  detail: '看详情',
  openOrca: '打开 Orca',
  reload: '重新读',
  openFailed: '打不开 Orca',
  goAhead: '没有要你定的，放心走',
  notSure: '读到的里面没有要你定的，但有没读到的，先别当没事',
  meanwhile: '你不在时会接着做的',
  nothingMeanwhile: '没有正在做或在等的事。',
  recommended: '（推荐）',
  waitingOn: (what: string) => `等待，${what}`,
  latest: '最新一条说明',
  noNote: '还没有说明。',
  noteFailed: (why: string) => `说明没读到：${why}。`,
}
