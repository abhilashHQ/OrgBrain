import hashlib


def scoped_id(workspace_id: str, original: str) -> str:
    """Keep existing Redwood identifiers and fit the 32-character conversation key."""
    if workspace_id == "redwood":
        return original
    return hashlib.sha256(f"{workspace_id}:{original}".encode()).hexdigest()[:32]
