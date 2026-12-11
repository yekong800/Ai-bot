/** Chinese descriptions for Feishu OAuth scopes, for showing what an authorization allows. */

/** Scopes 私信 itself relies on, shown first. */
export const DM_USED_SCOPES = ["im:message", "im:message.send_as_user", "contact:user:search", "im:resource", "offline_access"];

const EXACT: Record<string, string> = {
  "im:message": "获取与发送单聊、群组消息",
  "im:message.send_as_user": "以你的身份发送消息",
  "im:message:send_as_bot": "以应用身份发送消息",
  "im:message:readonly": "读取单聊、群组消息",
  "im:message:recall": "撤回消息",
  "im:message:update": "更新（编辑）消息",
  "im:message.group_msg:get_as_user": "以你的身份读取群聊消息",
  "im:message.p2p_msg:get_as_user": "以你的身份读取单聊消息",
  "im:message.group_msg": "获取群组中所有消息",
  "im:message.pins:read": "查看置顶消息",
  "im:message.pins:write_only": "置顶 / 取消置顶消息",
  "im:message.reactions:read": "查看消息表情回复",
  "im:message.reactions:write_only": "添加 / 删除消息表情回复",
  "im:resource": "上传、下载消息里的图片和文件",
  "im:chat:read": "读取群信息",
  "im:chat:update": "更新群信息",
  "im:chat.members:read": "查看群成员",
  "im:chat.members:write_only": "添加 / 移除群成员",
  "im:chat.managers:write_only": "设置群管理员",
  "contact:user:search": "搜索通讯录里的同事",
  "contact:user.base:readonly": "获取用户基本信息（姓名、头像）",
  "contact:user.basic_profile:readonly": "获取用户基础资料",
  "contact:contact.base:readonly": "获取通讯录基本信息",
  "auth:user.id:read": "获取用户 ID",
  offline_access: "授权到期前自动续期",
  "search:message": "搜索消息",
  "search:docs:read": "搜索云文档",
  "mail:user_mailbox:readonly": "读取你的邮箱",
  "mail:user_mailbox.message:modify": "修改邮件（标记、移动等）",
};

const DOMAIN: Record<string, string> = {
  im: "消息",
  contact: "通讯录",
  base: "多维表格",
  bitable: "多维表格",
  docs: "云文档",
  docx: "文档",
  drive: "云空间",
  sheets: "电子表格",
  slides: "幻灯片",
  wiki: "知识库",
  task: "任务",
  approval: "审批",
  mail: "邮箱",
  minutes: "妙记",
  vc: "视频会议",
  board: "画板",
  space: "云空间",
  spark: "应用",
  search: "搜索",
  auth: "身份",
  calendar: "日历",
  attendance: "考勤",
  hire: "招聘",
};

const RESOURCE: Record<string, string> = {
  app: "应用",
  dashboard: "仪表盘",
  field: "字段",
  form: "表单",
  history: "历史记录",
  record: "记录",
  role: "角色",
  table: "数据表",
  view: "视图",
  workflow: "自动化流程",
  whiteboard: "画板",
  node: "节点",
  document: "文档",
  comment: "评论",
  content: "内容",
  media: "图片与附件",
  permission: "权限",
  member: "协作者",
  setting: "设置",
  secure_label: "密级标签",
  event: "事件",
  file: "文件",
  metadata: "元数据",
  view_record: "访问记录",
  quota_detail: "容量",
  spreadsheet: "表格",
  meta: "表格属性",
  presentation: "演示文稿",
  folder: "文件夹",
  shortcut: "快捷方式",
  attachment: "附件",
  custom_field: "自定义字段",
  section: "分组",
  tasklist: "清单",
  instance: "审批实例",
  meeting: "会议",
  meetingevent: "会议事件",
  note: "纪要",
  artifacts: "产物",
  space: "空间",
  chat: "群",
  feed: "会话列表",
  flag: "标记",
  feed_group_v1: "会话分组",
  membership_application: "入群申请",
  moderation: "发言权限",
  nickname: "群昵称",
  user_setting: "群个人设置",
  drive: "云空间",
  user: "用户",
  calendar: "日历",
  minutes: "妙记",
  record_v2: "记录",
};

const ACTION: Record<string, string> = {
  read: "读取",
  readonly: "只读",
  read_one: "读取",
  retrieve: "查看",
  write: "编辑",
  write_only: "写入",
  create: "创建",
  update: "更新",
  delete: "删除",
  copy: "复制",
  move: "移动",
  export: "导出",
  import: "导入",
  upload: "上传",
  download: "下载",
  search: "搜索",
  subscribe: "订阅",
  apply: "申请",
  auth: "授权",
  transfer: "转移",
  modify: "修改",
  shortcut: "创建快捷方式",
};

/** Describes a scope in Chinese: an exact entry when known, otherwise composed from its parts. */
export function describeScope(scope: string): string {
  if (EXACT[scope]) return EXACT[scope]!;
  const [domain = "", ...rest] = scope.split(":");
  const words: string[] = [];
  if (DOMAIN[domain]) words.push(DOMAIN[domain]!);
  for (const part of rest.flatMap((p) => p.split("."))) {
    const label = ACTION[part] ?? RESOURCE[part];
    if (label && !words.includes(label)) words.push(label);
  }
  return words.length > 1 ? words.join(" · ") : "（未收录的权限）";
}

/** Splits a granted scope string into the ones 私信 uses (in order) and the rest (sorted). */
export function splitScopes(scope: string): { used: string[]; missing: string[]; other: string[] } {
  const all = new Set(scope.split(/\s+/).filter(Boolean));
  return {
    used: DM_USED_SCOPES.filter((s) => all.has(s)),
    missing: DM_USED_SCOPES.filter((s) => !all.has(s)),
    other: [...all].filter((s) => !DM_USED_SCOPES.includes(s)).sort(),
  };
}
