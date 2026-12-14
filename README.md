# condproof

> 审一份 HTTP 条件请求前置条件处理策略（RFC 9110 §13）：并发写下守不守得住 lost update？求值与 RFC 参考一不一致？守不住就给一条可复现的见证请求。

零运行时依赖 · Node ≥ 20 · 离线可用 · MIT · 公开导出 52 个

## 痛点

`If-Match` / `If-None-Match` / `If-Unmodified-Since` / `If-Modified-Since` / `If-Range` 是 HTTP 乐观并发的全部家当，但它们几乎总是以「零散 if 语句」的形式散落在路由、中间件和 ORM 里。结果是一类很隐蔽的 bug：

- **守卫根本没生效**：`ifMatch` 被忽略、写方法进了 `ignoreMethods`、`If-None-Match: *` 被当成「永不匹配」——并发创建 / 更新被直接执行，丢更新；
- **验证器本身撑不住守卫**：只签发 `Last-Modified`（1 秒粒度），同一秒内的两次写共享日期，`If-Unmodified-Since` 放行第二次写；或签发弱 ETag 却用强比较，`If-Match` 恒 412（fail closed，不可用）；
- **求值顺序 / 比较强度偏离 RFC**：先判 `If-None-Match` 再判 `If-Match`、`If-Range` 的日期用 `<=` 而不是精确相等、有 `If-Match` 还去求值 `If-Unmodified-Since`——单测各自绿，合在一起与合规 origin 的判定分歧。

这些 bug 用「读代码」很难发现，因为每一条分支单独看都「合理」。`condproof` 把一份被声明的策略变成可审计对象：**结构证明**（不生成请求）与**见证搜索**（构造具体请求、同时问策略求值器与 RFC 参考求值器）两条独立证据交叉核对，给出三值结论。

## 它回答什么

- 输入：一份策略 JSON（`condproof.policy.v1`，见下表）与可选的单个请求 JSON。
- 输出：`sound`（0）/ `flawed`（1）/ `unproven`（3）三值结论；每条发现带规则码（`CPxxx`）、严重度、说明与具体见证（`lost-update` / `divergence` / `unusable`）；`check-request` 给出 `agree`（0）/ `diverge`（1）/ `unknown`（3）。
- 不做什么：不实现 HTTP 服务器、不代理真实请求、不改策略文件、不判断验证器「够不够随机」；未声明的步骤（`opaque`）一律弃权（`unproven`），不猜成标准行为。

## 快速上手

`examples/fixtures/` 里有 25 份合法策略夹具（`sound.json` 与 24 份各触发一类缺陷或弃权的夹具）、1 份非法 schema 夹具（`invalid-schema.json`）与 7 份请求夹具，共 33 个文件。不需要安装任何依赖：

```console
$ node bin/condproof.mjs audit examples/fixtures/sound.json
condproof 0.1.0 · HTTP 条件请求前置条件策略审计（RFC 9110 §13）
策略 sound-strong-validators · 验证器 ETag=strong Last-Modified=strong · 方法豁免 CONNECT、OPTIONS、TRACE
结构证明 sound（6 条义务）：
  [sound   ] G-IF-MATCH       If-Match 路径：带陈旧 ETag 的写被挡住 —— 强比较：陈旧标签不匹配 → 412（若签发的是弱 ETag，If-Match 恒失败，见 CP102）
  [sound   ] G-IUS            If-Unmodified-Since 路径：带过期日期的写被挡住 —— Last-Modified 声明为强验证器：并发修改后日期必然更大 → 比较为假 → 412
  [sound   ] G-INM-STAR       If-None-Match: * 路径：并发创建只有一个成功 —— * 在存在当前表示时为假 → 412：并发创建只有一个成功
  [sound   ] G-INM-TAG        If-None-Match: <tag> 路径：带当前标签的写被挡住 —— 弱比较：同一 opaque-tag（无论强弱）都匹配 → 412
  [sound   ] G-METHODS        所有状态变更方法都求值前置条件 —— PUT / PATCH / DELETE / POST 均不在 ignoreMethods 里
  [sound   ] G-SOME-GUARD     至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since） —— 可用且能挡住陈旧写的守卫：If-Match、If-Unmodified-Since
发现（0）：无
见证 0 条（lost-update 0 · divergence 0 · unusable 0）· 严重度 critical 0 / error 0 / warning 0 / unproven 0

结论 sound —— 没有任何丢失更新见证，求值与 RFC 9110 §13 参考一致，证明义务闭环
退出码 0
```

缺省 dial 里 `Last-Modified` 是弱验证器（1 秒粒度）——这是 RFC 允许、却守不住同秒并发写的典型配置：

```console
$ node bin/condproof.mjs audit examples/fixtures/defaults.json
condproof 0.1.0 · HTTP 条件请求前置条件策略审计（RFC 9110 §13）
策略 rfc-defaults · 验证器 ETag=strong Last-Modified=weak · 方法豁免 CONNECT、OPTIONS、TRACE
结构证明 unsound（6 条义务）：
  [sound   ] G-IF-MATCH       If-Match 路径：带陈旧 ETag 的写被挡住 —— 强比较：陈旧标签不匹配 → 412（若签发的是弱 ETag，If-Match 恒失败，见 CP102）
  [unsound ] G-IUS            If-Unmodified-Since 路径：带过期日期的写被挡住 —— Last-Modified 是弱验证器（1 秒粒度）：同一秒内的两次修改共享同一日期，比较仍为真
  [sound   ] G-INM-STAR       If-None-Match: * 路径：并发创建只有一个成功 —— * 在存在当前表示时为假 → 412：并发创建只有一个成功
  [sound   ] G-INM-TAG        If-None-Match: <tag> 路径：带当前标签的写被挡住 —— 弱比较：同一 opaque-tag（无论强弱）都匹配 → 412
  [sound   ] G-METHODS        所有状态变更方法都求值前置条件 —— PUT / PATCH / DELETE / POST 均不在 ignoreMethods 里
  [sound   ] G-SOME-GUARD     至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since） —— 可用且能挡住陈旧写的守卫：If-Match
发现（1）：
  [critical] CP110  lost-update-if-unmodified-since     Last-Modified 是弱验证器（1 秒粒度）：B 在同一秒（Mon, 14 Dec 2026 10:00:00 GMT）内写入，A 的 PUT + If-Unmodified-Since: Mon, 14 Dec 2026 10:00:00 GMT 仍被策略执行（204），覆盖 B 的修改
见证 1 条（lost-update 1 · divergence 0 · unusable 0）· 严重度 critical 1 / error 0 / warning 0 / unproven 0

结论 flawed —— 至少存在一条可复现的缺陷（丢失更新见证、不可用守卫或与 RFC 参考的判定分歧）
退出码 1
```

弱 ETag + `If-Match` 强比较：条件写恒 412，fail closed 的「不可用」也算缺陷（`unusable` 见证）：

```console
$ node bin/condproof.mjs audit examples/fixtures/weak-etag.json
condproof 0.1.0 · HTTP 条件请求前置条件策略审计（RFC 9110 §13）
策略 weak-etag · 验证器 ETag=weak Last-Modified=strong · 方法豁免 CONNECT、OPTIONS、TRACE
结构证明 sound（6 条义务）：
  [sound   ] G-IF-MATCH       If-Match 路径：带陈旧 ETag 的写被挡住 —— 强比较：陈旧标签不匹配 → 412（若签发的是弱 ETag，If-Match 恒失败，见 CP102）
  [sound   ] G-IUS            If-Unmodified-Since 路径：带过期日期的写被挡住 —— Last-Modified 声明为强验证器：并发修改后日期必然更大 → 比较为假 → 412
  [sound   ] G-INM-STAR       If-None-Match: * 路径：并发创建只有一个成功 —— * 在存在当前表示时为假 → 412：并发创建只有一个成功
  [sound   ] G-INM-TAG        If-None-Match: <tag> 路径：带当前标签的写被挡住 —— 弱比较：同一 opaque-tag（无论强弱）都匹配 → 412
  [sound   ] G-METHODS        所有状态变更方法都求值前置条件 —— PUT / PATCH / DELETE / POST 均不在 ignoreMethods 里
  [sound   ] G-SOME-GUARD     至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since） —— 可用且能挡住陈旧写的守卫：If-Match、If-Unmodified-Since
发现（1）：
  [warning ] CP102  weak-etag-if-match-unusable         策略签发弱 ETag（W/"v1"）而 If-Match 用强比较：即使表示没变，PUT + If-Match: W/"v1" 也恒得 412（RFC 参考同为 412）—— 条件写 fail closed，不可用
见证 1 条（lost-update 0 · divergence 0 · unusable 1）· 严重度 critical 0 / error 0 / warning 1 / unproven 0

结论 flawed —— 至少存在一条可复现的缺陷（丢失更新见证、不可用守卫或与 RFC 参考的判定分歧）
退出码 1
```

策略把 `ifNoneMatch` 标为 `opaque`：该步行为未声明，结论是 `unproven`（退出码 3），不冒充 `sound`：

```console
$ node bin/condproof.mjs audit examples/fixtures/opaque-step.json
condproof 0.1.0 · HTTP 条件请求前置条件策略审计（RFC 9110 §13）
策略 opaque-step · 验证器 ETag=strong Last-Modified=strong · 方法豁免 CONNECT、OPTIONS、TRACE
结构证明 unproven（7 条义务）：
  [unproven] OPAQUE-ifNoneMatch ifNoneMatch 的求值行为已声明 —— 策略把 ifNoneMatch 标为 opaque：该步的求值行为未声明，无法证明
  [sound   ] G-IF-MATCH       If-Match 路径：带陈旧 ETag 的写被挡住 —— 强比较：陈旧标签不匹配 → 412（若签发的是弱 ETag，If-Match 恒失败，见 CP102）
  [sound   ] G-IUS            If-Unmodified-Since 路径：带过期日期的写被挡住 —— Last-Modified 声明为强验证器：并发修改后日期必然更大 → 比较为假 → 412
  [unproven] G-INM-STAR       If-None-Match: * 路径：并发创建只有一个成功 —— ifNoneMatch 标为 opaque：该步行为未声明
  [unproven] G-INM-TAG        If-None-Match: <tag> 路径：带当前标签的写被挡住 —— ifNoneMatch 标为 opaque：该步行为未声明
  [sound   ] G-METHODS        所有状态变更方法都求值前置条件 —— PUT / PATCH / DELETE / POST 均不在 ignoreMethods 里
  [sound   ] G-SOME-GUARD     至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since） —— 可用且能挡住陈旧写的守卫：If-Match、If-Unmodified-Since
发现（1）：
  [unproven] CP150  unmodeled-behavior                  策略把 ifNoneMatch 标为 opaque：该步的求值行为未声明，无法判定（弃权）
见证 0 条（lost-update 0 · divergence 0 · unusable 0）· 严重度 critical 0 / error 0 / warning 0 / unproven 1

结论 unproven —— 策略声明了模型外（opaque）行为或两层证据矛盾；不冒充 sound
退出码 3
```

`--quiet` 只输出结论词（脚本里接 `$?` 用）：

```console
$ node bin/condproof.mjs audit examples/fixtures/defaults.json --quiet
flawed
退出码 1
```

`check-request` 对同一个请求分别问策略求值器与 RFC 参考求值器：

```console
$ node bin/condproof.mjs check-request examples/fixtures/sound.json examples/fixtures/request-put-stale-if-match.json
condproof 0.1.0 · 单个请求的判定对照
策略 sound-strong-validators
请求 PUT · 请求头 if-match: "v1" · 当前表示 exists=true etag="v2" last-modified=Mon, 14 Dec 2026 10:00:01 GMT · 无条件响应 204
策略判定 precondition-failed 412（1 步）：
  [evaluated] ifMatch → false
RFC 9110 §13 参考 precondition-failed 412 · ignored：（无）
结论 agree —— 策略判定与 RFC 9110 §13 参考一致：precondition-failed 412
退出码 0
```

```console
$ node bin/condproof.mjs check-request examples/fixtures/ifmatch-ignored.json examples/fixtures/request-put-stale-if-match.json
condproof 0.1.0 · 单个请求的判定对照
策略 ifmatch-ignored
请求 PUT · 请求头 if-match: "v1" · 当前表示 exists=true etag="v2" last-modified=Mon, 14 Dec 2026 10:00:01 GMT · 无条件响应 204
策略判定 perform 204（6 步）：
  [ignored  ] ifMatch（policy）
  [skipped  ] ifUnmodifiedSince（absent）
  [skipped  ] ifNoneMatch（absent）
  [skipped  ] ifModifiedSince（absent）
  [skipped  ] ifRange（not-applicable）
  [evaluated] perform → true（unconditional）
RFC 9110 §13 参考 precondition-failed 412 · ignored：（无）
结论 diverge（CP111） —— 策略判为 perform 204，RFC 参考为 precondition-failed 412（CP111 lost-update-if-match-ignored）
退出码 1
```

```console
$ node bin/condproof.mjs check-request examples/fixtures/opaque-step.json examples/fixtures/request-get-if-none-match.json
condproof 0.1.0 · 单个请求的判定对照
策略 opaque-step
请求 GET · 请求头 if-none-match: "v1" · 当前表示 exists=true etag="v1" last-modified=Mon, 14 Dec 2026 10:00:00 GMT · 无条件响应 200
策略判定 unknown （无状态码）（3 步）：
  [skipped  ] ifMatch（absent）
  [skipped  ] ifUnmodifiedSince（absent）
  [opaque   ] ifNoneMatch
RFC 9110 §13 参考 not-modified 304 · ignored：（无）
结论 unknown（CP150） —— 策略把 ifNoneMatch 标为 opaque：该步的求值行为未声明，判定不可得（弃权）
退出码 3
```

`rules` 列出全部规则：

```console
$ node bin/condproof.mjs rules
condproof 0.1.0 · 规则表（25 条 / 6 层）

[validator] 验证器层 —— 策略签发什么验证器（ETag / Last-Modified 的强度与可用性）
  CP101  critical  validator-none                      既不签发 ETag 也不签发 Last-Modified：客户端构造不出条件写，只能无条件覆盖
  CP102  warning   weak-etag-if-match-unusable         签发的弱 ETag 过不了 If-Match 强比较：If-Match 条件写恒 412（fail closed，不可用）

[guard] 守卫层 —— 每条条件写路径是否挡住陈旧写（lost-update 见证）
  CP110  critical  lost-update-if-unmodified-since     Last-Modified 是弱验证器：同一秒内两次写共享日期，If-Unmodified-Since 放行第二次写
  CP111  critical  lost-update-if-match-ignored        ifMatch 声明为 ignore：带 If-Match 的写被直接执行（RFC 要求不匹配时 412）
  CP112  critical  lost-update-if-none-match-ignored   ifNoneMatch 声明为 ignore：If-None-Match: * 的并发创建被直接执行
  CP113  critical  lost-update-if-none-match-star      If-None-Match: * 被当成永不匹配（always-true）：已存在资源上的条件创建被执行
  CP114  critical  lost-update-if-unmodified-ignored   ifUnmodifiedSince 声明为 ignore：带过期日期的 If-Unmodified-Since 写被执行
  CP115  critical  lost-update-method-ignored          状态变更方法被列进 ignoreMethods：该方法上的前置条件全部不求值

[compare] 比较层 —— 比较强度与通配符 * 的语义（RFC 9110 §8.8.3.2 / §13.1）
  CP116  error     if-none-match-ignored               ifNoneMatch 声明为 ignore：带 If-None-Match 的 GET 未被判 304
  CP120  error     if-match-weak-compare               If-Match 用弱比较：If-Match: W/"v1" 对当前 "v1" 被放行（RFC 要求强比较 → 412）
  CP121  critical  lost-update-if-match-weak-compare   弱 ETag + If-Match 弱比较：语义等价的并发修改保持同一 opaque-tag，条件写被放行
  CP122  critical  if-none-match-strong-compare        If-None-Match 用强比较：请求里的弱标签对当前标签不匹配，条件写被执行（RFC 要求弱比较 → 412）
  CP123  error     if-none-match-star-always-false     If-None-Match: * 恒匹配（always-false）：对不存在资源的条件创建被判 412（RFC 201）

[order] 顺序层 —— 求值顺序、方法豁免、非 2xx 短路（RFC 9110 §13.2）
  CP130  error     order-deviation                     order 与 RFC 9110 §13.2.2 的步骤顺序不一致：具体请求上策略与参考判定分歧
  CP131  error     non2xx-evaluated-first              non2xx 声明为 evaluate-first：本应 404 的请求被前置条件改判 412（RFC §13.2.1 必须忽略）
  CP132  error     method-not-ignored                  ignoreMethods 漏掉 CONNECT / OPTIONS / TRACE 之一：该方法的请求被前置条件改判
  CP133  error     if-modified-since-always            ifModifiedSince 声明为 always：有 If-None-Match 时仍求值 If-Modified-Since（RFC 必须忽略）
  CP134  error     if-unmodified-since-always          ifUnmodifiedSince 声明为 always：有 If-Match 时仍求值 If-Unmodified-Since（RFC 必须忽略）
  CP135  error     if-modified-since-ignored           ifModifiedSince 声明为 ignore：带 If-Modified-Since 的 GET 未被判 304

[range] 范围层 —— If-Range 的强比较与精确日期（RFC 9110 §13.1.5）
  CP140  error     if-range-weak-etag                  If-Range 用弱比较：If-Range: W/"v1" 对当前标签应用 Range 回 206（RFC 强比较 → 忽略 Range 回 200）
  CP141  error     if-range-date-le                    If-Range 的日期用 <= 比较而非精确相等：日期晚于 Last-Modified 仍应用 Range 回 206（RFC → 200）
  CP142  error     if-range-ignored                    If-Range 声明为 ignore：Range 无条件应用，陈旧的 If-Range 仍回 206（RFC → 200）
  CP143  error     if-range-date-not-strong            ifRange 为 date-exact 但 Last-Modified 是弱验证器：If-Range 日期被当成强验证器，回 206（RFC → 200）

[meta] 元层 —— 模型外行为或两层证据矛盾时弃权
  CP150  unproven  unmodeled-behavior                  策略把某步标为 opaque：该步求值行为未声明，无法判定（弃权）
  CP151  unproven  proof-witness-contradiction         结构证明与见证搜索互相矛盾，或未决义务没有说明原因
退出码 0
```

## 策略 dial（审计对象）

缺省值即 RFC 9110 的标准语义；每一个非标准取值都是一条「被声明的偏离」。

| 字段 | 取值 | 缺省 | 含义 |
|---|---|---|---|
| `schema` | `condproof.policy.v1` | 必填 | 版本标识；不匹配 → `PolicyError`（退出 2） |
| `validators.etag` | `strong` / `weak` / `none` | `strong` | 资源签发什么 ETag；`weak` 过不了 If-Match 强比较（CP102） |
| `validators.lastModified` | `strong` / `weak` / `none` | `weak` | Last-Modified 是强验证器还是 1 秒粒度的弱验证器（CP110 / CP143） |
| `ifMatch` | `strong` / `weak` / `ignore` / `opaque` | `strong` | If-Match 的比较强度或是否被忽略 |
| `ifUnmodifiedSince` | `standard` / `always` / `ignore` / `opaque` | `standard` | 有 If-Match 时是否仍求值（RFC 要求忽略） |
| `ifNoneMatch` | `weak` / `strong` / `ignore` / `opaque` | `weak` | If-None-Match 的比较强度或是否被忽略 |
| `ifNoneMatchStar` | `exists` / `always-true` / `always-false` | `exists` | `*` 的语义：存在时为假 / 恒真 / 恒假 |
| `ifModifiedSince` | `standard` / `always` / `ignore` / `opaque` | `standard` | 方法与非 If-None-Match 门槛是否生效 |
| `ifRange` | `standard` / `weak-etag` / `date-le` / `date-exact` / `ignore` / `opaque` | `standard` | If-Range 的标签比较与日期比较（精确相等 vs `<=`） |
| `order` | 五步的一个排列 | RFC 顺序 | 步骤求值顺序：`ifMatch` → `ifUnmodifiedSince` → `ifNoneMatch` → `ifModifiedSince` → `ifRange` |
| `non2xx` | `ignore-preconditions` / `evaluate-first` | `ignore-preconditions` | 无条件响应非 2xx 时是否仍求值前置条件（CP131） |
| `ignoreMethods` | 方法名数组 | `CONNECT, OPTIONS, TRACE` | 哪些方法完全跳过前置条件；写入 `PUT/PATCH/DELETE/POST` → CP115 |

未知字段、非法枚举、`order` 不是五步排列、重复方法名一律 `PolicyError`，不静默回落缺省值。

请求 JSON（`check-request` 的第二个参数）：

```json
{
  "method": "PUT",
  "headers": { "If-Match": "\"v1\"" },
  "representation": { "exists": true, "etag": "\"v1\"", "lastModified": "Mon, 14 Dec 2026 10:00:00 GMT" },
  "unconditionalStatus": 204,
  "lastModifiedStrong": false
}
```

`lastModifiedStrong` 缺省 `false`（弱验证器口径）；`check-request` 会按策略的 `validators.lastModified` 自动覆盖它。时间戳固定（`T0 = 2026-12-14T10:00:00Z`），不读系统时钟。

## 两条独立证据 + 交叉核对

| 路径 | 怎么做 | 用途 |
|---|---|---|
| `provePolicy`（结构证明，`src/proof.mjs`） | **不生成任何请求、不 import 求值器与见证搜索**，只从 dial 推导每条更新守卫义务是否必然挡住陈旧写 | 给出 sound 的依据；只关于 lost-update 守卫 |
| `collectWitnesses`（见证搜索，`src/witness.mjs`） | 构造具体请求（固定 T0/T1），**同时**问策略求值器与 RFC 参考求值器；只有策略真的放行、真的分歧或守卫真的不可用才出见证 | 找到就给出可复现的请求；找不到不代表 sound |
| `crossCheck`（`src/audit.mjs`） | 两层证据必须同向，否则发 `CP151`（`unproven`）弃权 | 防止「证明说 sound 却有丢失更新见证」这类自相矛盾 |

- 证明说 `sound` 却找到 `lost-update` 见证 → `CP151 proof:witness-mismatch`；
- 证明说 `unsound` 却拿不出守卫缺陷见证（`GUARD_CODES = CP101, CP110–CP115, CP121, CP122`）→ `CP151 proof:missing-witness`；
- 证明说 `unproven` 却没有任何 `CP150` / `CP151` 说明原因 → `CP151 proof:no-reason`。

**口径说明**：`proof.status` 只关于「更新守卫（lost-update）」。`divergence` 见证（与 RFC 参考的分歧，如 CP130 顺序偏离、CP141 If-Range 日期用 `<=`）可以出现在 `proof = sound` 的策略里——那是求值缺陷，不是两层证据矛盾。`CP102` 是 fail-closed 的「不可用」，不算守卫缺陷见证。

**一个必须说清的事实**：CP101（无验证器）与 CP110（Last-Modified 弱验证器同秒写）的 lost-update 见证里，**RFC 参考求值器同样执行**（策略 204 / 参考 204）——缺陷在验证器强度而不在求值；其余守卫缺陷见证里参考求值器回 412，是策略单方面放行。

## 子命令

| 命令 | 说明 | 退出码 |
|---|---|---|
| `condproof audit <policy.json\|-> [--json] [--quiet]` | 审计一份策略 | 0 sound / 1 flawed / 3 unproven |
| `condproof check-request <policy.json\|-> <request.json\|-> [--json]` | 单个请求的判定对照 | 0 agree / 1 diverge / 3 unknown |
| `condproof rules [--json]` | 列出全部规则 | 0 |
| `condproof --help \| --version` | 用法 / 版本 | 0 |

`-` 表示从 stdin 读。用法错误、策略或请求文件不合法退出 2；`--json` 输出是纯 JSON（带 `version` 与 `exitCode`），不追加退出码文本行；人类可读输出的最后一行永远是 `退出码 N`。

## 25 条规则（6 层）

| 层 | 规则码 | 严重度 | 标题 | 说明 |
|---|---|---|---|---|
| validator | CP101 | critical | validator-none | 既不签发 ETag 也不签发 Last-Modified：客户端构造不出条件写，只能无条件覆盖 |
| validator | CP102 | warning | weak-etag-if-match-unusable | 签发的弱 ETag 过不了 If-Match 强比较：If-Match 条件写恒 412（fail closed，不可用） |
| guard | CP110 | critical | lost-update-if-unmodified-since | Last-Modified 是弱验证器：同一秒内两次写共享日期，If-Unmodified-Since 放行第二次写 |
| guard | CP111 | critical | lost-update-if-match-ignored | ifMatch 声明为 ignore：带 If-Match 的写被直接执行（RFC 要求不匹配时 412） |
| guard | CP112 | critical | lost-update-if-none-match-ignored | ifNoneMatch 声明为 ignore：If-None-Match: * 的并发创建被直接执行 |
| guard | CP113 | critical | lost-update-if-none-match-star | If-None-Match: * 被当成永不匹配（always-true）：已存在资源上的条件创建被执行 |
| guard | CP114 | critical | lost-update-if-unmodified-ignored | ifUnmodifiedSince 声明为 ignore：带过期日期的 If-Unmodified-Since 写被执行 |
| guard | CP115 | critical | lost-update-method-ignored | 状态变更方法被列进 ignoreMethods：该方法上的前置条件全部不求值 |
| compare | CP116 | error | if-none-match-ignored | ifNoneMatch 声明为 ignore：带 If-None-Match 的 GET 未被判 304 |
| compare | CP120 | error | if-match-weak-compare | If-Match 用弱比较：If-Match: W/"v1" 对当前 "v1" 被放行（RFC 要求强比较 → 412） |
| compare | CP121 | critical | lost-update-if-match-weak-compare | 弱 ETag + If-Match 弱比较：语义等价的并发修改保持同一 opaque-tag，条件写被放行 |
| compare | CP122 | critical | if-none-match-strong-compare | If-None-Match 用强比较：请求里的弱标签对当前标签不匹配，条件写被执行（RFC 要求弱比较 → 412） |
| compare | CP123 | error | if-none-match-star-always-false | If-None-Match: * 恒匹配（always-false）：对不存在资源的条件创建被判 412（RFC 201） |
| order | CP130 | error | order-deviation | order 与 RFC 9110 §13.2.2 的步骤顺序不一致：具体请求上策略与参考判定分歧 |
| order | CP131 | error | non2xx-evaluated-first | non2xx 声明为 evaluate-first：本应 404 的请求被前置条件改判 412（RFC §13.2.1 必须忽略） |
| order | CP132 | error | method-not-ignored | ignoreMethods 漏掉 CONNECT / OPTIONS / TRACE 之一：该方法的请求被前置条件改判 |
| order | CP133 | error | if-modified-since-always | ifModifiedSince 声明为 always：有 If-None-Match 时仍求值 If-Modified-Since（RFC 必须忽略） |
| order | CP134 | error | if-unmodified-since-always | ifUnmodifiedSince 声明为 always：有 If-Match 时仍求值 If-Unmodified-Since（RFC 必须忽略） |
| order | CP135 | error | if-modified-since-ignored | ifModifiedSince 声明为 ignore：带 If-Modified-Since 的 GET 未被判 304 |
| range | CP140 | error | if-range-weak-etag | If-Range 用弱比较：If-Range: W/"v1" 对当前标签应用 Range 回 206（RFC 强比较 → 忽略 Range 回 200） |
| range | CP141 | error | if-range-date-le | If-Range 的日期用 <= 比较而非精确相等：日期晚于 Last-Modified 仍应用 Range 回 206（RFC → 200） |
| range | CP142 | error | if-range-ignored | If-Range 声明为 ignore：Range 无条件应用，陈旧的 If-Range 仍回 206（RFC → 200） |
| range | CP143 | error | if-range-date-not-strong | ifRange 为 date-exact 但 Last-Modified 是弱验证器：If-Range 日期被当成强验证器，回 206（RFC → 200） |
| meta | CP150 | unproven | unmodeled-behavior | 策略把某步标为 opaque：该步求值行为未声明，无法判定（弃权） |
| meta | CP151 | unproven | proof-witness-contradiction | 结构证明与见证搜索互相矛盾，或未决义务没有说明原因 |

每条规则在 `src/` 里都有发射点，`npm run sync` 逐条核对（25 条 / 6 层 / 严重度 critical 9 · error 13 · warning 1 · unproven 2）。`witness: 'fixture'` 的 24 条被夹具矩阵真实触发；`CP151` 是防御性分支，只在注入证明或变异测试里触发。

## 库 API

`import * as condproof from 'condproof'`（或 `./src/index.mjs`）——公开导出 52 个，15 个模块 / 41 条内部依赖，分层表见 `ARCHITECTURE.md` 并由 `npm run sync` 断言只向下：

```js
import { auditPolicy, checkRequest, renderAudit, withExit, provePolicy, evaluateReference } from './src/index.mjs';

const result = auditPolicy(policy);
// result.verdict / result.exitCode / result.proof / result.findings / result.counts
process.stdout.write(withExit(renderAudit(result), result.exitCode));
```

常用入口：`auditPolicy(raw, { prove? })`、`checkRequest(rawPolicy, rawRequest)`、`checkPolicy(raw)`、`provePolicy(policy)`、`collectWitnesses(policy)`、`evaluatePolicy(policy, input)`、`evaluateReference(input)`、`normalizeRequest(input)`、`validatePolicy(raw)`、`parseEntityTag(text)`、`parseEntityTagList(value)`、`parseHttpDate(value, now?)`、`renderAudit(result, { quiet? })`、`renderCheckRequest(info)`、`renderRules()`、`toJson(result)`、`withExit(text, exitCode)`、`main(argv)`。

## 测试与门禁

- **91 条用例 / 10 个测试文件**（`node --test`，零依赖）：ETag 解析与强弱比较、HTTP-date 三种格式与 50 年规则、策略 dial 校验、RFC 参考求值器、策略求值器、结构证明、见证搜索、审计编排、渲染、CLI。
- `npm run sync`：规则表 / 依赖分层 / 版本号 / 导出计数 / README 数字九项对账。
- `npm run check:readme`：README 里每段 `console` 块在原树逐字节复跑，末行必须是 `退出码 N` 且与真实退出码一致；跑前跑后项目树 sha256 一致；用例数三向对齐（文档 = 静态 `test(` 计数 = 实跑 `# tests`）。
- `npm run mutate`：源码变异测试（每条变异必须红在 `expect` 指定的用例上）+ 对账脚本受控实验（故意改错 ARCHITECTURE / README / 规则表，确认 `sync` 真的会红）。
- `npm run stress`：每条命令跑 3 轮逐字节相同 + 库级 API 重跑投影一致 + 受控实验（比对器会红、换 cwd/TMPDIR 不变）。
- `npm run crosscheck`：外部基准与独立重实现交叉验证（见下）。
- `npm run demo`：`examples/demo.mjs` 依次跑 10 段审计 / 对照并打印渲染结果。

外部基准：`examples/external/preconform/`（MIT，Copyright (c) 2026 Wsh7Ash）的语料 —— `preconditions.json` 50 条、`dates.json` 21 条、`etag.json` 21 条。`evaluateReference`、`parseHttpDate`、`parseEntityTagList` 与三份语料逐条对账；`scripts/crosscheck.mjs` 另含一份不 import `src/` 求值器的独立六步参考重实现，在网格上与 `evaluateReference` / `evaluatePolicy` 逐项比对，并验证每条见证都为真、结论 / 退出码可独立重算。

## 依赖清单与运行 / 部署

- **运行时依赖**：无（只用 Node 内置模块：`node:fs`、`node:path`、`node:url`、`node:test`、`node:child_process`、`node:crypto`）。
- **环境**：Node.js ≥ 20（当前在 22.x 上验证），macOS / Linux / Windows 均可；全程离线，不访问网络、不读系统时钟。
- **运行**：`node bin/condproof.mjs <子命令> ...`；或 `npm link` 后直接用 `condproof ...`（`bin/condproof.mjs` 带可执行位）。
- **部署**：单仓库零构建，拷走即可用；也可作为库 `import` 进你的网关 / 中间件测试套件，把策略 JSON 放进 CI 做门禁（退出码 0/1/3 直接当 CI 状态）。
- **npm 脚本**：`test` / `sync` / `check:readme` / `mutate` / `stress` / `crosscheck` / `demo`。

## 近邻与差异化

- `Wsh7Ash/preconform`（0★，Python 3.11+）：RFC 9110 §13 一致性语料 + 参考实现 + 回环 origin，子命令 `etag/date/explain/corpus/check/demo`；把 `If-Range` 划给 `rangeconform`，Last-Modified 强度「视为给定」。本仓库**借用它的三份语料**做参考求值器的外部对账基准（已在 `examples/external/preconform/` 保留 LICENSE 与说明），但审计对象与结论形态不同。
- `Wsh7Ash/condcheck`（0★，Python）：录制交换的一致性 oracle（比对真实录制的请求 / 响应是否符合条件请求语义）。
- `Trysac/u246-etag-conditional`（0★，TS）：ETag 条件判断库。
- **condproof 的差异**：不实现服务器、不做录制回放合规、不替代匹配库；它审「**一份被声明的策略（dial 集合）**」在并发写下是否守得住 lost update，并给出**可复现见证**（lost-update / divergence / unusable 三类）+ 两条独立证据（结构证明 vs 见证搜索）+ 两层矛盾时 `CP151` 弃权 + 三值退出码（0/1/3）。

## 局限

- `sound` 只对这份策略成立：策略 dial 的语义就是 `src/evaluate.mjs` 实现的那一组；真实服务器若在策略之外还有别的行为，结论不适用。
- 见证搜索是固定时间戳下的有限确定性探针集合；「没找到见证」不构成 sound，sound 只来自结构证明与两层同向。
- 不检查 `Vary` / `Cache-Control` 缓存语义、不检查 `If-Match` 之外的认证授权、不验证真实网络时序。
- `opaque` 步骤一律 `unproven` 弃权，不猜标准行为；`CP110` / `CP101` 的见证里 RFC 参考同样执行——这是 RFC 的真实边界（合规但不安全），不是实现 bug。

## License 与外部语料

MIT（见 `LICENSE`）。`examples/external/preconform/` 下的语料与文档来自 `Wsh7Ash/preconform`，MIT，Copyright (c) 2026 Wsh7Ash，仅作外部对账基准。
