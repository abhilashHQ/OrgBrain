from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from orgbrain.auth import Caller, SlackCaller


@dataclass(frozen=True)
class Scope:
    workspace_id: str
    principals: tuple[str, ...]

    @classmethod
    def from_caller(cls, caller: "Caller | SlackCaller") -> "Scope":
        principals = [f"ws:{caller.workspace_id}"]
        if caller.user_id:
            principals.append(f"user:{caller.user_id}")
        return cls(caller.workspace_id, tuple(principals))

    @classmethod
    def from_payload(cls, payload: dict) -> "Scope":
        workspace_id, principals = payload.get("workspace_id"), payload.get("principals")
        if (not isinstance(workspace_id, str) or not workspace_id.strip()
                or not isinstance(principals, list) or not principals
                or not all(isinstance(p, str) and p.strip() for p in principals)):
            raise ValueError("missing or invalid workspace_id or principals")
        return cls(workspace_id, tuple(principals))

    @property
    def sees_redwood(self) -> bool:
        return self.workspace_id == "redwood" and "ws:redwood" in self.principals


REDWOOD = Scope("redwood", ("ws:redwood",))
