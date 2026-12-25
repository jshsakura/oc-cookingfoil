/**
 * Every line a Telegram alert or its buttons say, in the four languages the
 * project ships (ko, en, ja, zh). The admin picks one on the alerts tab
 * (the telegram integration's `lang`, Korean by default).
 *
 * A caller hands alert() a function of `t` instead of a finished string:
 *   alert("server", (t) => t("serverStarted"))
 * and alerts.js renders it once in the chosen language. t(key, params) falls
 * back to Korean when a language lacks a key.
 */
export const LANGS = ["ko", "en", "ja", "zh"];
export const DEFAULT_LANG = "ko";

const M = {
  "edge.blocked": { ko: "다운로드 자동 차단", en: "Download automatically blocked", ja: "ダウンロードの自動遮断", zh: "下载已自动阻止" },
  "edge.released": { ko: "다운로드 차단 해제", en: "Download block removed", ja: "ダウンロードの遮断解除", zh: "下载阻止已解除" },
  "edge.expired": { ko: "다운로드 차단 만료", en: "Download block expired", ja: "ダウンロードの遮断期限終了", zh: "下载阻止已到期" },
  "edge.detected": { ko: "다운로드 보안 탐지", en: "Download security detection", ja: "ダウンロードのセキュリティ検知", zh: "下载安全检测" },
  edgeUnknown: { ko: "사용자를 확인하지 못했습니다", en: "User could not be identified", ja: "利用者を特定できませんでした", zh: "无法识别用户" },
  edgeAddressCandidate: { ko: "같은 주소의 최근 사용자이며 요청자는 확인되지 않았습니다", en: "recent user of this address; requester unconfirmed", ja: "同じアドレスの最近の利用者です。リクエスト元は未確認です", zh: "此地址的近期用户，尚未确认请求者" },
  edgeNoExpiry: { ko: "활성 차단이 없습니다", en: "No active block", ja: "有効な遮断はありません", zh: "没有生效的阻止" },
  edgeInvalidTokens: { ko: "올바르지 않은 다운로드 토큰을 반복해서 보냈습니다", en: "Repeated invalid download tokens", ja: "無効なダウンロードトークンを繰り返し送信しました", zh: "重复发送无效的下载令牌" },
  edgeStaleTokens: { ko: "서명을 확인할 수 없는 다운로드 토큰을 반복해서 보냈습니다", en: "Repeated download tokens whose signatures could not be verified", ja: "署名を確認できないダウンロードトークンを繰り返し送信しました", zh: "重复发送无法验证签名的下载令牌" },
  edgeSummary: {
    ko: ({ action, who, reason, until, count }) => `${action}: ${who}\n사유: ${reason}\n관련 요청: ${count}건\n차단 종료: ${until}`,
    en: ({ action, who, reason, until, count }) => `${action}: ${who}\nReason: ${reason}\nRelated requests: ${count}\nBlock ends: ${until}`,
    ja: ({ action, who, reason, until, count }) => `${action}: ${who}\n理由: ${reason}\n関連リクエスト: ${count}件\n遮断終了: ${until}`,
    zh: ({ action, who, reason, until, count }) => `${action}：${who}\n原因：${reason}\n相关请求：${count}次\n阻止结束：${until}`,
  },
  // Titles, after the event's emoji (alerts.js EVENT_ICON)
  "event.device": { ko: "기기 승인 요청", en: "Console approval request", ja: "本体の承認リクエスト", zh: "主机批准请求" },
  "event.deviceApproved": { ko: "기기 승인", en: "Console approved", ja: "本体の承認", zh: "主机已批准" },
  "event.account": { ko: "구글 계정 승인 요청", en: "Google account approval request", ja: "Google アカウントの承認リクエスト", zh: "Google 账号批准请求" },
  "event.lockout": { ko: "로그인 실패 잠금", en: "Sign-in lockout", ja: "ログイン失敗によるロック", zh: "登录失败锁定" },
  "event.probe": { ko: "위험한 접근", en: "Suspicious access", ja: "危険なアクセス", zh: "可疑访问" },
  "event.inbox": { ko: "임시 공유", en: "Shared inbox", ja: "一時共有", zh: "临时共享" },
  "event.direct": { ko: "외부 다운로드 전용 주소", en: "External download address", ja: "外部ダウンロード専用アドレス", zh: "外部下载专用地址" },
  "event.nsz": { ko: "NSZ 변환", en: "NSZ conversion", ja: "NSZ 変換", zh: "NSZ 转换" },
  "event.security": { ko: "보안 감시", en: "Security watch", ja: "セキュリティ監視", zh: "安全监控" },
  "event.plugin": { ko: "플러그인", en: "Plugin", ja: "プラグイン", zh: "插件" },
  "eventDesc.plugin": {
    ko: "플러그인이 기동에 거듭 실패해 자동으로 꺼졌을 때, 서버가 죽는 원인이 되어 꺼졌을 때, 호출이 계속 실패해 잠시 쉬기 시작할 때 알립니다.",
    en: "Tells you when a plugin is switched off automatically after failing to start, after it brought the server down, or when its calls keep failing and it is paused.",
    ja: "プラグインが起動に失敗し続けて自動でオフになったとき、サーバーを止める原因となってオフになったとき、呼び出しが失敗し続けて休止に入ったときに知らせます。",
    zh: "插件因连续启动失败被自动关闭、因导致服务器停止被关闭，或调用持续失败而暂停时通知。",
  },
  "event.chat": { ko: "채팅 승인 요청", en: "Chat approval request", ja: "チャットの承認リクエスト", zh: "聊天批准请求" },
  "eventDesc.chat": {
    ko: "웹 페이지의 AI 채팅에서 사용자가 라이브러리 변경을 요청하면 알립니다. 관리 페이지의 AI 채팅에서 승인하거나 거절합니다.",
    en: "Tells you when someone asks the web page's AI chat for a library change. Approve or refuse it in the admin page's AI chat.",
    ja: "Web ページの AI チャットで利用者がライブラリの変更を依頼したときに知らせます。管理画面の AI チャットで承認または拒否します。",
    zh: "有人通过网页的 AI 聊天请求更改资料库时通知。请在管理页面的 AI 聊天中批准或拒绝。",
  },
  chatRequestHint: {
    ko: "관리 페이지의 AI 채팅에서 승인하거나 거절합니다. 서버를 다시 시작하면 요청은 사라집니다.",
    en: "Approve or refuse it in the admin page's AI chat. Restarting the server drops the request.",
    ja: "管理画面の AI チャットで承認または拒否します。サーバーを再起動するとリクエストは消えます。",
    zh: "请在管理页面的 AI 聊天中批准或拒绝。重启服务器会丢失该请求。",
  },
  "event.damaged": { ko: "손상 파일", en: "Damaged files", ja: "破損ファイル", zh: "损坏文件" },
  "eventDesc.damaged": {
    ko: "파일 검사에서 새로 손상된 게임 파일을 찾았을 때 알립니다. 한 번의 검사에서 찾은 것을 모아 한 통으로 보내고, 같은 파일은 다시 정상으로 확인되기 전까지 다시 알리지 않습니다.",
    en: "Tells you when the file check finds game files newly damaged. What one check finds goes in one message, and a file is not told again until it has been found fine.",
    ja: "ファイル検査で新たに破損したゲームファイルが見つかったときに知らせます。1 回の検査で見つかったものはまとめて 1 通で送り、同じファイルは正常と確認されるまで再び知らせません。",
    zh: "文件检查新发现损坏的游戏文件时通知。一次检查发现的会合并为一条消息，同一文件在再次确认正常之前不会重复通知。",
  },
  damagedFound: {
    ko: ({ n, lines }) => `파일 ${n}개가 손상된 것으로 확인됐습니다. 라이브러리에는 손상됨 라벨을 달고 그대로 둡니다. 관리 화면의 라이브러리 파일 탭에서 이유를 봅니다.\n\n${lines}`,
    en: ({ n, lines }) => `${n} file(s) were found damaged. They stay in the library with a Damaged label. The library files tab on the admin page says why.\n\n${lines}`,
    ja: ({ n, lines }) => `${n} 個のファイルが破損していると確認されました。ライブラリには破損ラベルを付けたまま残します。理由は管理画面のライブラリファイルタブで確認します。\n\n${lines}`,
    zh: ({ n, lines }) => `已确认 ${n} 个文件损坏。游戏库中保留它们并加上"已损坏"标签。原因可在管理页面的库文件标签页查看。\n\n${lines}`,
  },
  "damaged.truncated": { ko: ({ p }) => `파일이 잘렸습니다. ${p}%만 있습니다`, en: ({ p }) => `cut short, ${p}% there`, ja: ({ p }) => `途中で切れています。${p}% のみ`, zh: ({ p }) => `文件被截断，仅有 ${p}%` },
  "damaged.missing-content": { ko: "들어 있어야 할 내용 일부가 없습니다", en: "part of the content is missing", ja: "入っているべき内容の一部がありません", zh: "缺少部分应有内容" },
  "damaged.hash-mismatch": { ko: "내용이 원본과 다릅니다", en: "the content differs from the original", ja: "内容が元のものと異なります", zh: "内容与原始文件不同" },
  "damaged.unreadable": { ko: "파일을 읽지 못했습니다", en: "the file could not be read", ja: "ファイルを読み取れませんでした", zh: "无法读取文件" },
  "event.added": { ko: "새 게임 추가", en: "New games added", ja: "新しいゲームの追加", zh: "新增游戏" },
  "eventDesc.added": {
    ko: "라이브러리에 게임 파일이 새로 들어오면 알립니다. 첫 파일부터 10분 동안 들어온 것을 모아 한 통으로 보내고, 본편, 업데이트, DLC 는 게임별로 묶습니다. 옮기거나 이름을 바꾸거나 NSZ 로 바꾼 파일은 다시 알리지 않습니다.",
    en: "Tells you when game files newly arrive in the library. What arrives in the 10 minutes from the first file goes in one message, with a game's base, update and DLC together. A file moved, renamed or converted to NSZ is not told again.",
    ja: "ライブラリにゲームファイルが新しく入ったときに知らせます。最初のファイルから 10 分間に入ったものをまとめて 1 通で送り、本編、アップデート、DLC はゲームごとにまとめます。移動、名前の変更、NSZ への変換をしたファイルは再び知らせません。",
    zh: "游戏库中新增游戏文件时通知。从第一个文件起 10 分钟内新增的内容合并为一条消息，本体、更新和 DLC 按游戏归组。移动、改名或转换为 NSZ 的文件不会重复通知。",
  },
  "added.head": {
    ko: ({ games, files }) => `게임 ${games}개의 새 파일 ${files}개가 라이브러리에 들어왔습니다.`,
    en: ({ games, files }) => `New in the library: ${files} file(s) for ${games} game(s).`,
    ja: ({ games, files }) => `ライブラリに ${games} 本のゲームの新しいファイルが ${files} 個入りました。`,
    zh: ({ games, files }) => `游戏库新增了 ${games} 个游戏的 ${files} 个文件。`,
  },
  "added.base": { ko: "본편", en: "Base game", ja: "本編", zh: "本体" },
  "added.update": { ko: ({ v }) => `업데이트 ${v}`, en: ({ v }) => `Update ${v}`, ja: ({ v }) => `アップデート ${v}`, zh: ({ v }) => `更新 ${v}` },
  "added.dlc": { ko: ({ name }) => `DLC ${name}`, en: ({ name }) => `DLC ${name}`, ja: ({ name }) => `DLC ${name}`, zh: ({ name }) => `DLC ${name}` },
  "added.dlcMany": { ko: ({ n }) => `DLC ${n}개`, en: ({ n }) => `${n} DLC`, ja: ({ n }) => `DLC ${n} 個`, zh: ({ n }) => `${n} 个 DLC` },
  "added.titleId": { ko: ({ id }) => `타이틀 ID: ${id}`, en: ({ id }) => `Title ID: ${id}`, ja: ({ id }) => `タイトル ID: ${id}`, zh: ({ id }) => `标题 ID：${id}` },
  "added.released": { ko: ({ date }) => `${date} 발매`, en: ({ date }) => `Released ${date}`, ja: ({ date }) => `${date} 発売`, zh: ({ date }) => `${date} 发售` },
  "added.players": { ko: ({ n }) => `최대 ${n}인`, en: ({ n }) => `Up to ${n} players`, ja: ({ n }) => `最大 ${n} 人`, zh: ({ n }) => `最多 ${n} 人` },
  "added.speaks": { ko: "한국어 지원", en: "English supported", ja: "日本語対応", zh: "支持中文" },
  andMore: { ko: ({ n }) => `외 ${n}개`, en: ({ n }) => `and ${n} more`, ja: ({ n }) => `ほか ${n} 個`, zh: ({ n }) => `另有 ${n} 个` },
  "event.server": { ko: "서버 시작", en: "Server started", ja: "サーバー起動", zh: "服务器启动" },
  "event.test": { ko: "알림 시험", en: "Alert test", ja: "通知テスト", zh: "通知测试" },
  "eventDesc.device": {
    ko: "처음 보는 기기가 승인을 기다릴 때 알립니다. 기기가 남긴 메시지, 요청을 보낸 주소, 그 주소에서 최근 접속한 계정도 함께 보냅니다.",
    en: "Tells you when a console you have not seen before is waiting for approval. It also sends the message the console left, the address the request came from, and the accounts that recently connected from that address.",
    ja: "初めて見る本体が承認を待っているときに知らせます。本体が残したメッセージ、リクエストを送ったアドレス、そのアドレスから最近接続したアカウントも一緒に送ります。",
    zh: "从未见过的主机在等待批准时通知。同时发送主机留下的消息、发出请求的地址，以及最近从该地址连接过的账号。",
  },
  "eventDesc.deviceApproved": {
    ko: "관리자를 거치지 않고 기기가 승인되면 알립니다. 계정이 QR 로 승인했을 때, 다운로드로 등록됐을 때, 로그인으로 자동 승인됐을 때입니다. 어느 계정의 어떤 기기인지와 기종을 함께 보냅니다.",
    en: "Tells you when a console is approved without you: an account approving it by QR, a download enrolling it, or a sign-in approving it automatically. It also sends whose console it is, its name and its platform.",
    ja: "管理者を通さずに本体が承認されたときに知らせます。アカウントが QR で承認したとき、ダウンロードで登録されたとき、ログインで自動承認されたときです。どのアカウントのどの本体か、機種も一緒に送ります。",
    zh: "主机未经管理员批准即被批准时通知：账号通过二维码批准、通过下载注册，或登录时自动批准。同时发送是哪个账号的哪台主机及其机型。",
  },
  "eventDesc.account": {
    ko: "새 구글 계정이 들어와 승인을 기다릴 때 알립니다. 메일 주소는 앞 두 글자와 도메인만 보냅니다.",
    en: "Tells you when a new Google account has signed up and is waiting for approval. Only the first two letters of the e-mail address and its domain are sent.",
    ja: "新しい Google アカウントが入り、承認を待っているときに知らせます。メールアドレスは先頭の 2 文字とドメインだけを送ります。",
    zh: "新的 Google 账号进入并等待批准时通知。邮箱地址只发送前两个字符和域名。",
  },
  "eventDesc.lockout": {
    ko: "아이디나 비밀번호를 여러 번 틀린 주소를 잠갔을 때 알립니다. 우리 기기라면 로그 탭에서 풉니다.",
    en: "Tells you when an address was locked after too many wrong IDs or passwords. If it is your own console, unlock it on the log tab.",
    ja: "ID やパスワードを何度も間違えたアドレスをロックしたときに知らせます。自分の本体なら、ログタブで解除します。",
    zh: "因多次输错账号或密码而锁定某个地址时通知。如果是自己的主机，请在日志标签页中解除。",
  },
  "eventDesc.probe": {
    ko: "알려진 공격 경로나 도구를 로그인 전에 막았을 때 알립니다. 첫 건은 바로, 이어지는 것은 10분씩 모아 한 번에 보냅니다.",
    en: "Tells you when a known attack path or tool was blocked before sign-in. The first one is sent at once, and the ones that follow are gathered for 10 minutes and sent together.",
    ja: "既知の攻撃経路やツールをログイン前に遮断したときに知らせます。最初の 1 件はすぐに、続くものは 10 分ごとにまとめて送ります。",
    zh: "在登录前拦截已知的攻击路径或工具时通知。第一条立即发送，之后的每 10 分钟汇总发送一次。",
  },
  "eventDesc.inbox": {
    ko: "로그인한 사용자가 임시 공유함에 파일, 메모, 링크를 남기면 바로 알립니다. 올린 사람, 파일 수와 크기, 링크 수, 메모 첫 줄을 보냅니다.",
    en: "Tells you right away when a signed-in user leaves files, a note or links in the shared inbox. It sends who left them, the number and size of the files, the number of links and the first line of the note.",
    ja: "ログインしたユーザーが一時共有ボックスにファイル、メモ、リンクを残すと、すぐに知らせます。残した人、ファイルの数とサイズ、リンクの数、メモの 1 行目を送ります。",
    zh: "已登录的用户在临时共享箱中留下文件、备注或链接时立即通知。发送留下的人、文件数量和大小、链接数量以及备注的第一行。",
  },
  "eventDesc.direct": {
    ko: "외부 다운로드 전용 주소가 응답하지 않거나 다시 응답할 때 알립니다. 서버가 켜질 때의 상태는 켜졌다는 알림에 함께 적습니다.",
    en: "Tells you when the external download address stops answering or answers again. Its state when the server starts is written in the started alert.",
    ja: "外部ダウンロード専用アドレスが応答しなくなったとき、または再び応答したときに知らせます。サーバー起動時の状態は、起動の通知に一緒に書きます。",
    zh: "外部下载专用地址不再响应或恢复响应时通知。服务器启动时的状态会写在启动通知中。",
  },
  "eventDesc.nsz": {
    ko: "변환 대기열을 모두 처리했을 때와, 작업 공간이 모자라거나 잇달아 실패해 멈췄을 때 알립니다.",
    en: "Tells you when the conversion queue is all done, and when it paused because the work space ran short or conversions failed in a row.",
    ja: "変換待ちをすべて処理したときと、作業スペースが足りなくなったり失敗が続いたりして停止したときに知らせます。",
    zh: "转换队列全部处理完毕时，以及因工作空间不足或连续失败而暂停时通知。",
  },
  "eventDesc.security": {
    ko: "누가 로그인을 거듭 틀리기 시작하면 주소가 잠기기 전에 알리고, 6시간마다 그동안 틀린 로그인, 잠근 주소, 막은 요청을 모아 보냅니다. 틀린 로그인도 잠금도 없던 동안에는 보내지 않습니다.",
    en: "Tells you before an address is locked when someone starts getting sign-ins wrong again and again, and every 6 hours sends a summary of the wrong sign-ins, the locked addresses and the blocked requests. Nothing is sent for a period with no wrong sign-ins and no locks.",
    ja: "誰かがログインを何度も間違え始めたとき、アドレスがロックされる前に知らせます。また 6 時間ごとに、その間の誤ったログイン、ロックしたアドレス、遮断したリクエストをまとめて送ります。誤ったログインもロックもなかった間は送りません。",
    zh: "有人开始反复输错登录时，在地址被锁定之前通知；并每 6 小时汇总发送期间的错误登录、被锁定的地址和被拦截的请求。没有错误登录也没有锁定的时段不发送。",
  },
  "eventDesc.server": {
    ko: "서버가 켜질 때 알립니다. 업데이트 뒤나 예상하지 못한 재시작을 알 수 있고, 외부 다운로드 전용 주소의 상태도 함께 적습니다.",
    en: "Tells you when the server starts. You can tell an update or an unexpected restart, and the state of the external download address is written with it.",
    ja: "サーバーが起動したときに知らせます。アップデート後や予期しない再起動に気づけます。外部ダウンロード専用アドレスの状態も一緒に書きます。",
    zh: "服务器启动时通知。可以由此得知更新后或意外的重启，同时会写明外部下载专用地址的状态。",
  },
  detailTelegramFail: { ko: "텔레그램에 닿지 못했습니다", en: "Could not reach Telegram", ja: "Telegram に届きませんでした", zh: "无法连接到 Telegram" },
  detailHeldSame: { ko: "같은 일을 30분 안에 이미 알렸습니다", en: "The same event was already reported within 30 minutes", ja: "同じ件を 30 分以内にすでに知らせました", zh: "同一件事在 30 分钟内已通知过" },
  detailHeldBurst: { ko: "승인 요청이 몰려 창이 끝날 때 한 번에 알립니다", en: "Approval requests piled up, so they are sent together when the window ends", ja: "承認リクエストが集中したため、時間枠の終わりにまとめて知らせます", zh: "批准请求集中出现，将在时间窗口结束时一并通知" },
  testNeedSetup: { ko: "봇 토큰과 채팅 ID 를 먼저 넣습니다", en: "Enter the bot token and the chat ID first", ja: "先にボットトークンとチャット ID を入力します", zh: "请先填入机器人令牌和聊天 ID" },
  testOk: { ko: "시험 메시지를 보냈습니다", en: "The test message was sent", ja: "テストメッセージを送りました", zh: "已发送测试消息" },
  testFail: { ko: "보내지 못했습니다", en: "It could not be sent", ja: "送れませんでした", zh: "发送失败" },

  serverStarted: { ko: "서버가 기동되었습니다.", en: "The server has started.", ja: "サーバーが起動しました。", zh: "服务器已启动。" },
  directStartUp: {
    ko: "외부 다운로드 전용 주소도 정상적으로 응답하고 있습니다.",
    en: "The external download address is answering normally too.",
    ja: "外部ダウンロード専用アドレスも正常に応答しています。",
    zh: "外部下载专用地址也在正常响应。",
  },
  directStartDown: {
    ko: "외부 다운로드 전용 주소는 아직 응답하지 않습니다.",
    en: "The external download address is not answering yet.",
    ja: "外部ダウンロード専用アドレスはまだ応答していません。",
    zh: "外部下载专用地址尚未响应。",
  },
  directDown: {
    ko: "🔴 외부 다운로드 전용 주소가 응답하지 않습니다.",
    en: "🔴 The external download address is not answering.",
    ja: "🔴 外部ダウンロード専用アドレスが応答していません。",
    zh: "🔴 外部下载专用地址没有响应。",
  },
  directUp: {
    ko: "🟢 외부 다운로드 전용 주소가 다시 정상적으로 응답합니다.",
    en: "🟢 The external download address is answering normally again.",
    ja: "🟢 外部ダウンロード専用アドレスが再び正常に応答しています。",
    zh: "🟢 外部下载专用地址已恢复正常响应。",
  },

  "probe.uri-too-long": { ko: "지나치게 긴 주소", en: "An overlong address", ja: "長すぎるアドレス", zh: "过长的地址" },
  "probe.control-char": { ko: "주소 안의 제어 문자", en: "A control character in the address", ja: "アドレス内の制御文字", zh: "地址中的控制字符" },
  "probe.path-traversal": { ko: "상위 폴더로 빠져나가려는 주소", en: "An address climbing out of its folder", ja: "上位フォルダーへ抜け出そうとするアドレス", zh: "试图跳出上级目录的地址" },
  "probe.bad-path": { ko: "알려진 공격 경로", en: "A known attack path", ja: "既知の攻撃パス", zh: "已知的攻击路径" },
  "probe.bad-ua": { ko: "공격 도구", en: "An attack tool", ja: "攻撃ツール", zh: "攻击工具" },
  probeBlocked: {
    ko: ({ what, where }) => `⛔ ${what}: ${where} 를 로그인 전에 막았습니다.`,
    en: ({ what, where }) => `⛔ ${what}: blocked ${where} before sign-in.`,
    ja: ({ what, where }) => `⛔ ${what}: ${where} をログイン前にブロックしました。`,
    zh: ({ what, where }) => `⛔ ${what}：已在登录前拦截 ${where}。`,
  },
  probeDigest: {
    ko: ({ mins, count, addresses, top }) => `⛔ 지난 ${mins}분 동안 ${count}건을 더 막았습니다. 주소 ${addresses}곳에서 왔고, 많이 노린 경로는 ${top} 입니다.`,
    en: ({ mins, count, addresses, top }) => `⛔ Blocked ${count} more in the last ${mins} minutes, from ${addresses} addresses. Most tried: ${top}.`,
    ja: ({ mins, count, addresses, top }) => `⛔ 直近 ${mins} 分間にさらに ${count} 件をブロックしました。送信元アドレスは ${addresses} 件、よく狙われたパスは ${top} です。`,
    zh: ({ mins, count, addresses, top }) => `⛔ 过去 ${mins} 分钟内又拦截了 ${count} 次，来自 ${addresses} 个地址，最常尝试的路径：${top}。`,
  },

  pluginAutoOff: {
    ko: ({ id, why }) => `🧩 플러그인 ${id} 를 자동으로 껐습니다: ${why}. 관리 화면의 플러그인 페이지에서 원인을 보고 다시 켤 수 있습니다.`,
    en: ({ id, why }) => `🧩 The plugin ${id} was switched off automatically: ${why}. See why on the admin page's plugins page and switch it on again from there.`,
    ja: ({ id, why }) => `🧩 プラグイン ${id} を自動的にオフにしました: ${why}。管理画面のプラグインページで原因を確認し、再度オンにできます。`,
    zh: ({ id, why }) => `🧩 插件 ${id} 已被自动关闭：${why}。可在管理页面的插件页查看原因并重新开启。`,
  },
  pluginInstalled: {
    ko: ({ id, version }) => `🧩 플러그인 ${id} ${version} 을 관리 화면에서 설치했습니다. 꺼진 채로 들어와 있으니 직접 켜야 동작합니다.`,
    en: ({ id, version }) => `🧩 The plugin ${id} ${version} was installed from the admin page. It arrived switched off and does nothing until someone switches it on.`,
    ja: ({ id, version }) => `🧩 プラグイン ${id} ${version} を管理画面からインストールしました。オフの状態で入っており、手動でオンにするまで動きません。`,
    zh: ({ id, version }) => `🧩 已从管理页面安装插件 ${id} ${version}。它处于关闭状态，需要手动开启后才会运行。`,
  },
  pluginCooling: {
    ko: ({ id, minutes }) => `🧩 플러그인 ${id} 의 호출이 연달아 실패해 ${minutes}분 동안 쉽니다. 그동안은 다음 출처로 넘어갑니다.`,
    en: ({ id, minutes }) => `🧩 Calls to the plugin ${id} keep failing, so it is paused for ${minutes} minutes. Other sources are used meanwhile.`,
    ja: ({ id, minutes }) => `🧩 プラグイン ${id} の呼び出しが続けて失敗したため、${minutes} 分間休止します。その間は次の取得元を使います。`,
    zh: ({ id, minutes }) => `🧩 插件 ${id} 的调用连续失败，暂停 ${minutes} 分钟。期间将使用其他来源。`,
  },

  lockout: {
    ko: "🔒 아이디나 비밀번호를 여러 번 틀린 주소를 잠갔습니다. 우리 기기라면 관리 화면의 로그 탭에서 풉니다.",
    en: "🔒 An address that got the ID or password wrong several times is locked out. If it is one of yours, unlock it on the admin page's log tab.",
    ja: "🔒 ID かパスワードを何度も間違えたアドレスをロックしました。自分の機器なら管理画面のログタブで解除します。",
    zh: "🔒 多次输错账号或密码的地址已被锁定。如果是自己的设备，请在管理页面的日志标签中解除。",
  },

  securityTrying: {
    ko: ({ ip, place, count, max, path }) => `👀 ${ip} (${place}) 에서 로그인을 ${count}번 틀렸습니다. ${max}번이 되면 이 주소를 막습니다.\n🎯 경로: ${path}`,
    en: ({ ip, place, count, max, path }) => `👀 ${ip} (${place}) has failed to sign in ${count} times. At ${max} the address is locked out.\n🎯 Path: ${path}`,
    ja: ({ ip, place, count, max, path }) => `👀 ${ip} (${place}) からのログインが ${count} 回失敗しました。${max} 回になるとこのアドレスをブロックします。\n🎯 パス: ${path}`,
    zh: ({ ip, place, count, max, path }) => `👀 ${ip}（${place}）已登录失败 ${count} 次。达到 ${max} 次将封锁该地址。\n🎯 路径：${path}`,
  },
  securityDigest: {
    ko: ({ hours, fails, ips, locks, denied, locked, top }) => `📊 지난 ${hours}시간 보안 요약\n❌ 틀린 로그인 ${fails}번 (주소 ${ips}곳)\n🔒 새로 잠근 주소 ${locks}곳 · 지금 잠긴 주소 ${locked}곳\n⛔ 거절한 요청 ${denied}건${top ? `\n🎯 가장 많이 틀린 주소: ${top}` : ""}`,
    en: ({ hours, fails, ips, locks, denied, locked, top }) => `📊 Security summary, last ${hours} hours\n❌ Failed sign-ins: ${fails} (from ${ips} addresses)\n🔒 Newly locked: ${locks} · locked now: ${locked}\n⛔ Refused requests: ${denied}${top ? `\n🎯 Most failures: ${top}` : ""}`,
    ja: ({ hours, fails, ips, locks, denied, locked, top }) => `📊 直近 ${hours} 時間のセキュリティ概要\n❌ ログイン失敗 ${fails} 回（アドレス ${ips} 件）\n🔒 新たにブロック ${locks} 件 · 現在ブロック中 ${locked} 件\n⛔ 拒否したリクエスト ${denied} 件${top ? `\n🎯 最も失敗の多いアドレス: ${top}` : ""}`,
    zh: ({ hours, fails, ips, locks, denied, locked, top }) => `📊 过去 ${hours} 小时安全摘要\n❌ 登录失败 ${fails} 次（${ips} 个地址）\n🔒 新封锁 ${locks} 个 · 当前封锁 ${locked} 个\n⛔ 拒绝的请求 ${denied} 次${top ? `\n🎯 失败最多的地址：${top}` : ""}`,
  },

  account: {
    ko: ({ email }) => `🆕 새 구글 계정이 들어왔습니다.\n📧 계정: ${email}\n관리 화면의 계정 탭에서 승인합니다.`,
    en: ({ email }) => `🆕 A new Google account signed in.\n📧 Account: ${email}\nApprove it on the admin page's accounts tab.`,
    ja: ({ email }) => `🆕 新しい Google アカウントがログインしました。\n📧 アカウント: ${email}\n管理画面のアカウントタブで承認します。`,
    zh: ({ email }) => `🆕 有新的 Google 账号登录。\n📧 账号：${email}\n请在管理页面的账户标签中批准。`,
  },

  device: {
    ko: ({ code, note, lines }) => `🔢 기기 코드 ${code}\n${note ? `💬 메시지: ${note}\n` : ""}${lines}콘솔 화면의 코드와 같은지 확인한 뒤 승인합니다.`,
    en: ({ code, note, lines }) => `🔢 Console code ${code}\n${note ? `💬 Message: ${note}\n` : ""}${lines}Approve once it matches the code on the console's screen.`,
    ja: ({ code, note, lines }) => `🔢 本体コード ${code}\n${note ? `💬 メッセージ: ${note}\n` : ""}${lines}本体の画面のコードと同じか確かめてから承認します。`,
    zh: ({ code, note, lines }) => `🔢 主机代码 ${code}\n${note ? `💬 留言：${note}\n` : ""}${lines}请确认与主机屏幕上的代码一致后再批准。`,
  },
  deviceApproved: {
    ko: ({ account, name, platform, how }) => `✅ 기기를 승인했습니다 (${how}).\n👤 계정: ${account ?? "없음"}\n${name ? `🏷️ 기기 이름: ${name}\n` : ""}🎮 기종: ${platform}`,
    en: ({ account, name, platform, how }) => `✅ A console was approved (${how}).\n👤 Account: ${account ?? "none"}\n${name ? `🏷️ Console name: ${name}\n` : ""}🎮 Platform: ${platform}`,
    ja: ({ account, name, platform, how }) => `✅ 本体を承認しました（${how}）。\n👤 アカウント: ${account ?? "なし"}\n${name ? `🏷️ 本体の名前: ${name}\n` : ""}🎮 機種: ${platform}`,
    zh: ({ account, name, platform, how }) => `✅ 主机已批准（${how}）。\n👤 账号：${account ?? "无"}\n${name ? `🏷️ 主机名称：${name}\n` : ""}🎮 机型：${platform}`,
  },
  "approvedHow.qr": { ko: "계정의 QR 승인", en: "approved by its account's QR", ja: "アカウントの QR 承認", zh: "账号二维码批准" },
  "approvedHow.download": { ko: "다운로드로 등록", en: "enrolled by a download", ja: "ダウンロードで登録", zh: "通过下载注册" },
  "approvedHow.auto": { ko: "로그인으로 자동 승인", en: "approved automatically at sign-in", ja: "ログインで自動承認", zh: "登录时自动批准" },
  deviceName: { ko: ({ name }) => `🏷️ 기기 이름: ${name}`, en: ({ name }) => `🏷️ Console name: ${name}`, ja: ({ name }) => `🏷️ 本体の名前: ${name}`, zh: ({ name }) => `🏷️ 主机名称：${name}` },
  deviceOwner: {
    ko: ({ owner, how }) => `👤 받은 계정: ${owner} (${how})`,
    en: ({ owner, how }) => `👤 Downloaded by: ${owner} (${how})`,
    ja: ({ owner, how }) => `👤 受け取ったアカウント: ${owner} (${how})`,
    zh: ({ owner, how }) => `👤 下载账号：${owner}（${how}）`,
  },
  "download.used": { ko: "다른 기기에서 이미 쓴 다운로드", en: "a download already used on another console", ja: "別の本体で使用済みのダウンロード", zh: "已在其他主机上使用的下载" },
  "download.expired": { ko: "기한이 지난 다운로드", en: "an expired download", ja: "期限切れのダウンロード", zh: "已过期的下载" },
  "download.revoked": { ko: "취소된 다운로드", en: "a revoked download", ja: "取り消されたダウンロード", zh: "已撤销的下载" },
  "download.waiting": { ko: "다운로드", en: "a download", ja: "ダウンロード", zh: "下载" },
  requesterFrom: { ko: ({ ip, place }) => `📍 보낸 곳: ${ip} (${place})`, en: ({ ip, place }) => `📍 From: ${ip} (${place})`, ja: ({ ip, place }) => `📍 送信元: ${ip} (${place})`, zh: ({ ip, place }) => `📍 来源：${ip}（${place}）` },
  requesterAccounts: {
    ko: ({ names, more }) => `👥 같은 주소에서 접속한 계정: ${names}${more ? ` 외 ${more}명` : ""}`,
    en: ({ names, more }) => `👥 Accounts seen from the same address: ${names}${more ? ` and ${more} more` : ""}`,
    ja: ({ names, more }) => `👥 同じアドレスから接続したアカウント: ${names}${more ? ` ほか ${more} 名` : ""}`,
    zh: ({ names, more }) => `👥 同一地址登录过的账号：${names}${more ? ` 等另外 ${more} 个` : ""}`,
  },
  requesterApp: { ko: ({ app }) => `📱 앱: ${app}`, en: ({ app }) => `📱 App: ${app}`, ja: ({ app }) => `📱 アプリ: ${app}`, zh: ({ app }) => `📱 应用：${app}` },
  "place.google": { ko: "구글 계정", en: "Google account", ja: "Googleアカウント", zh: "谷歌账号" },
  "place.server": { ko: "이 서버", en: "this server", ja: "このサーバー", zh: "本服务器" },
  "place.tailscale": { ko: "Tailscale", en: "Tailscale", ja: "Tailscale", zh: "Tailscale" },
  "place.home": { ko: "집 안", en: "home network", ja: "家庭内", zh: "家庭网络" },
  "place.outside": { ko: "집 밖", en: "outside", ja: "外部", zh: "外部" },
  moreWaiting: {
    ko: ({ count, kind }) => `⏳ ${count}개 ${{ account: "계정이", chat: "채팅 요청이" }[kind] ?? "기기가"} 더 승인을 기다립니다. 관리 페이지에서 확인합니다.`,
    en: ({ count, kind }) => `⏳ ${count} more ${{ account: "accounts", chat: "chat requests" }[kind] ?? "consoles"} are waiting for approval. Check the admin page.`,
    ja: ({ count, kind }) => `⏳ さらに ${count} 件の${{ account: "アカウント", chat: "チャットのリクエスト" }[kind] ?? "本体"}が承認を待っています。管理画面で確認します。`,
    zh: ({ count, kind }) => `⏳ 还有 ${count} 个${{ account: "账号", chat: "聊天请求" }[kind] ?? "主机"}在等待批准，请在管理页面查看。`,
  },

  inbox: {
    ko: ({ user, files, size, links, memo }) => `📦 ${user} 님이 파일 ${files}개(${size}), 링크 ${links}개를 올렸습니다.${memo ? `\n📝 메모: ${memo}` : ""}`,
    en: ({ user, files, size, links, memo }) => `📦 ${user} shared ${files} files (${size}) and ${links} links.${memo ? `\n📝 Note: ${memo}` : ""}`,
    ja: ({ user, files, size, links, memo }) => `📦 ${user} さんがファイル ${files} 件 (${size})、リンク ${links} 件を共有しました。${memo ? `\n📝 メモ: ${memo}` : ""}`,
    zh: ({ user, files, size, links, memo }) => `📦 ${user} 分享了 ${files} 个文件（${size}）和 ${links} 个链接。${memo ? `\n📝 备注：${memo}` : ""}`,
  },

  nszDrained: {
    ko: ({ done, saved, failed, kept }) => `✅ 변환 대기열을 모두 처리했습니다. ${done}개를 변환해 ${saved}를 줄였습니다. ${kept ? "원본은 보관 폴더에 있다가 보관 시간이 지나면 휴지통으로 가며, 휴지통을 비워야 그만큼 공간이 생깁니다." : "검증을 마친 원본은 지웠습니다."}${failed ? ` 실패 ${failed}개는 변환 탭에서 확인합니다.` : ""}`,
    en: ({ done, saved, failed, kept }) => `✅ The conversion queue is done: ${done} files converted, ${saved} smaller. ${kept ? "The originals are kept for now and go to the trash when their time is up; the space comes back once the trash is emptied." : "The verified originals were deleted."}${failed ? ` ${failed} failed; see the conversion tab.` : ""}`,
    ja: ({ done, saved, failed, kept }) => `✅ 変換キューをすべて処理しました。${done} 件を変換して ${saved} 小さくしました。${kept ? "元のファイルは保管フォルダーにあり、保管時間が過ぎるとごみ箱に移ります。ごみ箱を空にするとその分の空きができます。" : "検証を終えた元のファイルは削除しました。"}${failed ? `失敗した ${failed} 件は変換タブで確認します。` : ""}`,
    zh: ({ done, saved, failed, kept }) => `✅ 转换队列已全部处理：转换 ${done} 个，缩小 ${saved}。${kept ? "原文件暂时保留在保管文件夹中，到期后移入回收站，清空回收站后才会腾出这些空间。" : "已验证的原文件已删除。"}${failed ? `失败的 ${failed} 个请在转换标签中查看。` : ""}`,
  },
  nszNoSpace: {
    ko: ({ free, name, size, trash = "0 B", kept = "0 B", hasTrash = true, hasKept = false, partial = "0 B", hasPartial = false }) => `💾 남은 공간이 ${free}라 ${name}(${size})를 변환할 작업 공간이 모자라 멈췄습니다. 서버는 공간을 만들려고 아무것도 지우지 않습니다. ${
      hasTrash && hasKept ? `이 디스크의 휴지통에 ${trash}, 보관 중인 변환 원본에 ${kept}가 있습니다. 변환 탭에서 보관 원본을 지금 비우기로 휴지통에 보내고 관리 페이지에서 휴지통을 비우면 그만큼 공간이 생깁니다.`
      : hasTrash ? `이 디스크의 휴지통에 ${trash}가 있으며 관리 페이지에서 휴지통을 비우면 그만큼 공간이 생깁니다.`
      : hasKept ? `휴지통은 비어 있고, 보관 중인 변환 원본에 ${kept}가 있습니다. 변환 탭에서 지금 비우기로 휴지통에 보낸 뒤 휴지통을 비우면 그만큼 공간이 생깁니다.`
      : "휴지통과 보관 원본으로는 공간을 만들 수 없으니 이 디스크의 다른 파일을 정리합니다."}${hasPartial ? ` 서버가 멈출 때 끊긴 복사본 ${partial}가 아직 남아 있습니다. 원본이 어디에도 없어 지우지 않았으니 파일 관리자로 확인합니다.` : ""} 그 뒤 변환 탭에서 다시 시작합니다.`,
    en: ({ free, name, size, trash = "0 B", kept = "0 B", hasTrash = true, hasKept = false, partial = "0 B", hasPartial = false }) => `💾 Paused: only ${free} free, not enough room to convert ${name} (${size}). The server deletes nothing to make room. ${
      hasTrash && hasKept ? `The trash on this disk holds ${trash} and the kept originals ${kept}; send the kept originals to the trash with Empty now on the conversion tab, then empty the trash on the admin page to free that much.`
      : hasTrash ? `The trash on this disk holds ${trash}; emptying it on the admin page frees that much.`
      : hasKept ? `The trash is empty, and the kept originals hold ${kept}; send them to the trash with Empty now on the conversion tab, then empty the trash to free that much.`
      : "Neither the trash nor kept originals can free space, so clear other files on this disk."}${hasPartial ? ` Copies cut short when the server stopped still hold ${partial}; their originals are nowhere else, so they were not deleted. Check them in a file manager.` : ""} Then start again on the conversion tab.`,
    ja: ({ free, name, size, trash = "0 B", kept = "0 B", hasTrash = true, hasKept = false, partial = "0 B", hasPartial = false }) => `💾 空き容量が ${free} しかなく、${name} (${size}) を変換する作業領域が足りないため停止しました。サーバーは空きを作るために何も削除しません。${
      hasTrash && hasKept ? `このディスクのごみ箱に ${trash}、保管中の変換元ファイルに ${kept} あります。変換タブの今すぐ空にするで保管中の元ファイルをごみ箱に送り、管理ページでごみ箱を空にするとその分の空きができます。`
      : hasTrash ? `このディスクのごみ箱に ${trash} あり、管理ページでごみ箱を空にするとその分の空きができます。`
      : hasKept ? `ごみ箱は空で、保管中の変換元ファイルに ${kept} あります。変換タブの今すぐ空にするでごみ箱に送ってからごみ箱を空にするとその分の空きができます。`
      : "ごみ箱と保管中の元ファイルでは空きを作れないため、このディスクのほかのファイルを整理します。"}${hasPartial ? `サーバーが止まったときに途中で切れたコピーが ${partial} 残っています。元のファイルがほかにないため削除していないので、ファイルマネージャーで確認します。` : ""}その後、変換タブで再開します。`,
    zh: ({ free, name, size, trash = "0 B", kept = "0 B", hasTrash = true, hasKept = false, partial = "0 B", hasPartial = false }) => `💾 剩余空间只有 ${free}，不足以转换 ${name}（${size}），已暂停。服务器不会为腾出空间而删除任何文件。${
      hasTrash && hasKept ? `此磁盘的回收站中有 ${trash}，保留的转换原文件有 ${kept}。在转换标签中用立即清空把保留的原文件移入回收站，再在管理页面清空回收站即可腾出这些空间。`
      : hasTrash ? `此磁盘的回收站中有 ${trash}，在管理页面清空回收站即可腾出这些空间。`
      : hasKept ? `回收站是空的，保留的转换原文件有 ${kept}。在转换标签中用立即清空把它们移入回收站，再清空回收站即可腾出这些空间。`
      : "回收站和保留的原文件都无法腾出空间，请整理此磁盘上的其他文件。"}${hasPartial ? `服务器停止时中断的副本仍占用 ${partial}；它们的原文件已不在别处，因此没有删除，请用文件管理器检查。` : ""}然后在转换标签中重新开始。`,
  },
  nszFailures: {
    ko: ({ count, reason }) => `⚠️ 변환이 ${count}번 잇달아 실패해 멈췄습니다. 마지막 이유: ${reason}`,
    en: ({ count, reason }) => `⚠️ Paused after ${count} conversions failed in a row. Last reason: ${reason}`,
    ja: ({ count, reason }) => `⚠️ 変換が ${count} 回続けて失敗したため停止しました。最後の理由: ${reason}`,
    zh: ({ count, reason }) => `⚠️ 转换连续失败 ${count} 次，已暂停。最后原因：${reason}`,
  },

  testSent: {
    ko: ({ on }) => `✅ 알림 연결을 확인했습니다. 지금 받는 알림: ${on}`,
    en: ({ on }) => `✅ The alert connection works. Alerts on now: ${on}`,
    ja: ({ on }) => `✅ 通知の接続を確認しました。いま受け取る通知: ${on}`,
    zh: ({ on }) => `✅ 通知连接正常。当前接收的通知：${on}`,
  },
  // Between two sentences: Japanese and Chinese run them together.
  gap: { ko: " ", en: " ", ja: "", zh: "" },
  none: { ko: "없음", en: "none", ja: "なし", zh: "无" },

  approveButton: { ko: "✅ 승인", en: "✅ Approve", ja: "✅ 承認", zh: "✅ 批准" },
  refuseButton: { ko: "❌ 거절", en: "❌ Refuse", ja: "❌ 拒否", zh: "❌ 拒绝" },
  spent: { ko: "이미 처리했거나 만료된 요청입니다", en: "This request was already handled or has expired", ja: "処理済みか期限切れのリクエストです", zh: "该请求已处理或已过期" },
  handled: { ko: "이미 관리 화면에서 처리한 요청입니다", en: "This request was already handled on the admin page", ja: "管理画面ですでに処理したリクエストです", zh: "该请求已在管理页面处理" },
  approved: { ko: "승인했습니다", en: "Approved", ja: "承認しました", zh: "已批准" },
  needOwner: { ko: "어느 계정에 붙일지 정해지지 않았습니다. 관리자 화면에서 승인하거나, 알림 설정을 관리자 계정으로 한 번 저장합니다", en: "No account is set to receive this console. Approve it on the admin page, or save the alert settings once from an admin account", ja: "この本体を登録するアカウントが決まっていません。管理画面で承認するか、管理者アカウントで通知設定を一度保存してください", zh: "尚未指定接收这台主机的账户。请在管理页面批准，或用管理员账户保存一次提醒设置" },
  deviceLimit: { ko: ({ n }) => `이 계정은 기기를 최대 ${n}대까지 등록할 수 있습니다. 쓰지 않는 기기를 해제한 뒤 다시 승인합니다`, en: ({ n }) => `This account can register up to ${n} consoles. Remove a console it no longer uses, then approve again`, ja: ({ n }) => `このアカウントに登録できる本体は最大 ${n} 台です。使っていない本体を解除してから、もう一度承認してください`, zh: ({ n }) => `此账户最多可以登记 ${n} 台主机。请先解除不再使用的主机，然后重新批准` },
  refusedDevice: { ko: "거절했습니다. 기기가 다시 요청하면 또 알립니다", en: "Refused. If the console asks again, you will hear again", ja: "拒否しました。本体がもう一度リクエストしたらまた通知します", zh: "已拒绝。主机再次请求时会再次通知" },
  refusedAccount: { ko: "거절했습니다. 계정은 사용 중지 상태가 됩니다", en: "Refused. The account is now disabled", ja: "拒否しました。アカウントは利用停止になります", zh: "已拒绝。该账号已停用" },
  otherChat: { ko: "이 대화에서는 처리할 수 없습니다", en: "This cannot be handled from this chat", ja: "この会話では処理できません", zh: "无法在此对话中处理" },
  notAllowed: { ko: "승인할 수 있는 사용자로 등록되지 않았습니다", en: "You are not listed as someone who may approve", ja: "承認できるユーザーとして登録されていません", zh: "您未被登记为可批准的用户" },
  someone: { ko: "누군가", en: "Someone", ja: "誰か", zh: "某人" },
  decidedBy: { ko: ({ who, line }) => `${who} 님이 ${line}.`, en: ({ who, line }) => `${who}: ${line}.`, ja: ({ who, line }) => `${who} さんが${line}。`, zh: ({ who, line }) => `${who}：${line}。` },
};

/** The translator for one language: t(key, params) → string. Pure. */
export function translator(lang = DEFAULT_LANG) {
  const l = LANGS.includes(lang) ? lang : DEFAULT_LANG;
  return (key, params = {}) => {
    const entry = M[key];
    if (!entry) return key;
    const v = entry[l] ?? entry[DEFAULT_LANG];
    return typeof v === "function" ? v(params) : v;
  };
}

/** A message for alert(): a string as it is, or a function of `t` (and `lang`, for parts said elsewhere) rendered in `lang`. Pure. */
export const render = (message, lang) => (typeof message === "function" ? message(translator(lang), lang) : String(message ?? ""));

/** Every key with every language, for the tests. */
export const keysForTests = () => Object.fromEntries(Object.entries(M).map(([k, v]) => [k, Object.keys(v)]));
