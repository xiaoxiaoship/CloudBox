"""CloudBox bridge plugin for AstrBot.

Install this file under AstrBot's data/plugins/ directory. The plugin talks to
the CloudBox astrbot-bridge plugin and never receives admin/security write
capabilities from CloudBox.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import aiohttp

from astrbot.api import llm_tool
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.star import Context, Star, register


@register(
    "astrbot_plugin_cloudbox",
    "CloudBox",
    "通过 CloudBox astrbot-bridge 查询网盘状态、只读封禁和白名单设置",
    "1.0.0",
)
class CloudBoxPlugin(Star):
    """AstrBot-side client for the CloudBox bridge plugin."""

    def __init__(self, context: Context, config: dict[str, Any] | None = None):
        super().__init__(context)
        self.config = config or {}
        self.cloudbox_url = str(self.config.get("cloudbox_url", "")).rstrip("/")
        self.auth_token = str(self.config.get("auth_token", ""))
        self.verify_ssl = bool(self.config.get("verify_ssl", False))
        self.ca_cert = str(self.config.get("ca_cert", "")).strip()
        self.timeout = aiohttp.ClientTimeout(
            total=float(self.config.get("timeout_seconds", 10))
        )

    def _config_error(self) -> str | None:
        if not self.cloudbox_url.startswith(("http://", "https://")):
            return "CloudBox 未配置 cloudbox_url，请填写 http:// 或 https:// 地址。"
        if not self.auth_token or self.auth_token == "CHANGE_ME_BEFORE_USE":
            return "CloudBox 未配置 auth_token，请填写桥接插件的 X-Auth-Token。"
        return None

    async def _request(
        self, method: str, path: str, body: dict[str, Any] | None = None
    ) -> tuple[int, Any]:
        error = self._config_error()
        if error is not None:
            raise ValueError(error)

        url = f"{self.cloudbox_url}/api/plugins/astrbot-bridge{path}"
        headers = {
            "X-Auth-Token": self.auth_token,
            "Accept": "application/json",
        }
        if body is not None:
            headers["Content-Type"] = "application/json"

        import ssl

        ssl_context: bool | ssl.SSLContext = True
        if not self.verify_ssl:
            ssl_context = False
        elif self.ca_cert:
            ssl_context = ssl.create_default_context(cafile=self.ca_cert)

        async with aiohttp.ClientSession(timeout=self.timeout) as session:
            async with session.request(
                method,
                url,
                headers=headers,
                json=body,
                ssl=ssl_context,
            ) as response:
                text = await response.text()
                try:
                    payload = json.loads(text) if text else {}
                except json.JSONDecodeError:
                    payload = {"message": text[:500]}
                return response.status, payload

    @staticmethod
    def _error_text(status: int, payload: Any) -> str:
        if status == 401:
            return "CloudBox 鉴权失败：请检查 auth_token 是否与网盘端一致。"
        if status == 503:
            return "CloudBox 桥接插件尚未配置 authToken，请先在网盘插件配置中设置。"
        if status == 400:
            message = payload.get("message") if isinstance(payload, dict) else None
            return f"CloudBox 拒绝了请求：{message or '参数不合法'}"
        if status == 404:
            return "CloudBox 桥接接口不存在：请确认 astrbot-bridge 插件已启用。"
        message = payload.get("message") if isinstance(payload, dict) else None
        return f"CloudBox 返回错误（HTTP {status}）：{message or '未知错误'}"

    @staticmethod
    def _format_status(stats: dict[str, Any]) -> str:
        memory = stats.get("memory") or {}
        total = int(memory.get("total") or 0)
        used = int(memory.get("used") or 0)
        percent = (used / total * 100) if total else 0
        return (
            "CloudBox 状态\n"
            f"在线用户：{stats.get('onlineUsers', 0)}\n"
            f"运行时间：{stats.get('uptimeSeconds', 0)} 秒\n"
            f"平台：{stats.get('platform', '-')}\n"
            f"内存：{percent:.1f}%"
        )

    @staticmethod
    def _format_bans(bans: list[dict[str, Any]]) -> str:
        if not bans:
            return "当前没有封禁记录。"
        lines = [f"当前封禁 {len(bans)} 条："]
        for ban in bans[:20]:
            scope = ban.get("scope", "-")
            target = ban.get("target", "-")
            feature = ban.get("feature", "-")
            until = ban.get("until", "-")
            lines.append(f"- [{scope}] {target} / {feature} / 到 {until}")
        if len(bans) > 20:
            lines.append(f"……其余 {len(bans) - 20} 条已省略")
        return "\n".join(lines)

    @staticmethod
    def _coerce_setting_value(raw: str) -> Any:
        if raw.lower() in ("true", "false"):
            return raw.lower() == "true"
        if raw.isdigit():
            return int(raw)
        return raw

    @llm_tool(name="cloudbox_status")
    async def cloudbox_status_tool(self, event: AstrMessageEvent) -> str:
        """查询 CloudBox 网盘当前状态，包括在线用户、运行时间和内存占用。"""
        try:
            status, payload = await self._request("GET", "/status")
            if status != 200:
                return self._error_text(status, payload)
            return self._format_status(payload.get("stats") or {})
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            return f"无法连接 CloudBox：{exc}"
        except ValueError as exc:
            return str(exc)

    @llm_tool(name="cloudbox_bans")
    async def cloudbox_bans_tool(self, event: AstrMessageEvent) -> str:
        """查询 CloudBox 当前封禁的 IP 或账户列表（只读）。"""
        try:
            status, payload = await self._request("GET", "/bans")
            if status != 200:
                return self._error_text(status, payload)
            return self._format_bans(payload.get("bans") or [])
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            return f"无法连接 CloudBox：{exc}"
        except ValueError as exc:
            return str(exc)

    @llm_tool(name="cloudbox_set")
    async def cloudbox_set_tool(
        self, event: AstrMessageEvent, key: str, value: str
    ) -> str:
        """修改 CloudBox 白名单内的常规设置（不允许安全策略、WAF、封禁类设置）。

        Args:
            key(string): 设置项，例如 allow_public_registration 或 user.defaultQuotaBytes
            value(string): 新值，布尔值填 true/false，数字直接填写
        """
        try:
            status, payload = await self._request(
                "POST",
                "/settings",
                {"key": key, "value": self._coerce_setting_value(value)},
            )
            if status != 200:
                return self._error_text(status, payload)
            return f"CloudBox 设置已更新：{key} = {value}"
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            return f"无法连接 CloudBox：{exc}"
        except ValueError as exc:
            return str(exc)

    @llm_tool(name="cloudbox_frp")
    async def cloudbox_frp_tool(self, event: AstrMessageEvent, action: str) -> str:
        """查看或控制 CloudBox 的 FRP 状态。

        Args:
            action(string): status、start、stop 或 restart
        """
        action = action.strip().lower()
        if action not in ("status", "start", "stop", "restart"):
            return "action 只允许 status、start、stop、restart"
        try:
            if action == "status":
                status, payload = await self._request("GET", "/frp")
            else:
                status, payload = await self._request(
                    "POST", "/frp", {"action": action}
                )
            if status != 200:
                return self._error_text(status, payload)
            frp = payload.get("frp") or {}
            return (
                "CloudBox FRP\n"
                f"可用：{frp.get('available', False)}\n"
                f"运行中：{frp.get('running', False)}\n"
                f"PID：{frp.get('pid') or '-'}\n"
                f"错误：{frp.get('error') or '-'}"
            )
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            return f"无法连接 CloudBox：{exc}"
        except ValueError as exc:
            return str(exc)

    @filter.command("cb_status")
    async def cb_status(self, event: AstrMessageEvent):
        """查询 CloudBox 状态。"""
        try:
            status, payload = await self._request("GET", "/status")
            if status != 200:
                yield event.plain_result(self._error_text(status, payload))
                return
            yield event.plain_result(self._format_status(payload.get("stats") or {}))
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            yield event.plain_result(f"无法连接 CloudBox：{exc}")
        except ValueError as exc:
            yield event.plain_result(str(exc))

    @filter.command("cb_bans")
    async def cb_bans(self, event: AstrMessageEvent):
        """查询 CloudBox 当前封禁列表（只读）。"""
        try:
            status, payload = await self._request("GET", "/bans")
            if status != 200:
                yield event.plain_result(self._error_text(status, payload))
                return
            yield event.plain_result(self._format_bans(payload.get("bans") or []))
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            yield event.plain_result(f"无法连接 CloudBox：{exc}")
        except ValueError as exc:
            yield event.plain_result(str(exc))

    @filter.command("cb_frp")
    async def cb_frp(self, event: AstrMessageEvent):
        """查看或控制 CloudBox FRP：/cb_frp status|start|stop|restart。"""
        text = (event.message_str or "").strip()
        parts = text.split(maxsplit=1)
        action = parts[1].strip().lower() if len(parts) > 1 else "status"
        if action not in ("status", "start", "stop", "restart"):
            yield event.plain_result(
                "用法：/cb_frp status|start|stop|restart"
            )
            return

        try:
            if action == "status":
                status, payload = await self._request("GET", "/frp")
            else:
                status, payload = await self._request(
                    "POST", "/frp", {"action": action}
                )
            if status != 200:
                yield event.plain_result(self._error_text(status, payload))
                return

            frp = payload.get("frp") or {}
            lines = [
                "CloudBox FRP",
                f"可用：{frp.get('available', False)}",
                f"运行中：{frp.get('running', False)}",
                f"PID：{frp.get('pid') or '-'}",
            ]
            if frp.get("error"):
                lines.append(f"错误：{frp['error']}")
            yield event.plain_result("\n".join(lines))
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            yield event.plain_result(f"无法连接 CloudBox：{exc}")
        except ValueError as exc:
            yield event.plain_result(str(exc))

    @filter.command("cb_set")
    async def cb_set(self, event: AstrMessageEvent):
        """修改 CloudBox 白名单常规设置：/cb_set key value。"""
        text = (event.message_str or "").strip()
        parts = text.split(maxsplit=2)
        if len(parts) < 3:
            yield event.plain_result(
                "用法：/cb_set <key> <value>\n"
                "例如：/cb_set allow_public_registration true"
            )
            return

        key, raw_value = parts[1], parts[2].strip()
        value: Any = raw_value
        if raw_value.lower() in ("true", "false"):
            value = raw_value.lower() == "true"
        elif raw_value.isdigit():
            value = int(raw_value)

        try:
            status, payload = await self._request(
                "POST", "/settings", {"key": key, "value": value}
            )
            if status != 200:
                yield event.plain_result(self._error_text(status, payload))
                return
            yield event.plain_result(f"CloudBox 设置已更新：{key} = {value}")
        except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
            yield event.plain_result(f"无法连接 CloudBox：{exc}")
        except ValueError as exc:
            yield event.plain_result(str(exc))
