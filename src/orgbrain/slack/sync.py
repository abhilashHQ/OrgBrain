from sqlalchemy.exc import IntegrityError

from orgbrain.db import SlackEvent
from orgbrain.slack import scoped_id


async def first_time(sessions, event_id: str, workspace_id: str = "redwood") -> bool:
    try:
        async with sessions.begin() as s:
            s.add(SlackEvent(event_id=scoped_id(workspace_id, event_id)))
        return True
    except IntegrityError:
        return False


def event_key(message: dict, channel_id: str) -> str:
    return message.get("client_msg_id") or message["ts"] + channel_id
