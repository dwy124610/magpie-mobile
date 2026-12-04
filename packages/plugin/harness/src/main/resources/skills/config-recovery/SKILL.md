---
name: config-recovery
description: 核对和恢复路由组、模型槽位、Profile、号池和账号配置。
---

# 配置恢复与复核

- 多步骤任务用 `todo_write` 列出取证、办理与复核，按工具输出调整步骤。
- 先用 `read_config` 或 `read_accounts` 唯一确定对象和当前值。授权或目标有歧义时只问一个具体问题。
- 用 `apply_change` 提交本轮明确授权的改动。获取回执后回读状态。遇到等待确认、取消、过期或读回失败时据实反馈。
