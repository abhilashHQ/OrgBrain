"""Builds data.js (demo documents, passages, threads) and icons.js. Fails if a cited passage isn't in its document.

python docs/brand/redesign/build-data.py <path to lucide-react/dist/esm/icons>
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = Path(__file__).parent
FIX = ROOT / "web/fixtures/documents"
IDS = {
    "bill": "dsid_85ee9562e05d457b9e32785343777359", "support": "dsid_ae2e969d0b924ebbb19ab2f5d1b95125",
    "estimator": "dsid_fee94d81c032494cbfce8094468f0973", "ttl25": "dsid_9f2e6aa7f6c14b1db1c6f922a1d4b4d7",
    "ttl24": "dsid_b8ab9778e36543159da49dba3ad9c76d", "rotate": "dsid_f90b68cdda834c6fb4c76508d359c72f",
}
docs = {}
for key, i in IDS.items():
    docs[key] = json.loads((FIX / f"{i}.json").read_text(encoding="utf8"))
docs["canary"] = json.loads((ROOT / "site/public/demo/docs/dsid_58775c96ffbc477eb44669b2035b39af.json").read_text(encoding="utf8"))
for key, suffix in (("ledger", "5ce1627c"), ("lodestar", "16bb0166"), ("q4ops", "14ee8547")):
    docs[key] = json.loads(next(FIX.glob(f"*{suffix}.json")).read_text(encoding="utf8"))
docs = {k: {f: d[f] for f in ("doc_id", "source", "title", "content")} for k, d in docs.items()}

P = {
    "basis": ("bill", "Nadia Rahman", "2026-02-21", "Suggestions estimator uses compute-cost basis from cost-attribution aggregates (GPU-sec + token pricing) and excludes invoice-only items (platform fees, support add-ons, taxes) and can diverge from net invoiced totals due to credits/commit discounts."),
    "rollout": ("bill", "Mei Lin", "2026-02-22", "If Arkadia enabled caching at 50% for 12 hours, observed savings will be ~25% of the headline daily number for those 24h windows."),
    "fallback": ("support", "Chloe Martin", "", "In optimize-suggestions logs for arkadia-finance, price source = `catalog_fallback` for multiple suggestion computations"),
    "novbill": ("estimator", "Hassan Mirza", "", "We’re not reading billing tables in v0."),
    "ttl_new": ("ttl25", "Sofia Almeida", "2025-11-03", "Handshake tokens now default to TTL 120 seconds (was 180s) due to replay-risk hardening."),
    "ttl_old": ("ttl24", "Marisol Ortega", "2025-02-08", "Handshake tokens are single-use and TTL-limited (default 180s)."),
    "can_plan": ("canary", "matt_sre", "", "Resuming scoped canary now for us-west-2 (10% traffic, internal/beta only). Rollout policy: 10% ramp, 45m steady-state watch. Auto-rollback triggers: error rate > 0.5% or policy breach."),
    "can_block": ("canary", "ben_security", "", "Block global rollout until PR merged + CI + verification."),
    "can_open": ("canary", "amanda", "", "We'll reconvene at 18:15 UTC to decide on wider rollout."),
    "rot_cache": ("rotate", "Diego Morales", "2026-03-10", "rotation job updates api_key table but does not trigger cache invalidation for entries keyed by api_key_id in legacy caches."),
    "rot_flush": ("rotate", "Support log", "2026-03-11", "SRE manually flushed legacy cache prefix for brighthealth-ai on redis-cluster-prod-3"),
    "rot_guard": ("rotate", "Support log", "2026-03-11", "panels will prefer live index read when an API key rotation event is detected in the last 24h, bypassing cache for affected orgs."),
    "gl_owner": ("ledger", "Eval Budget Ledger", "", "Finance owns final mapping of billing_tag to GL codes."),
    "gl_rules": ("lodestar", "Priya", "", "In the Route Settings there's a 'Billing mapping' where you define mapping rules: tag -> GL code or cloud cost center."),
    "gl_sheet": ("q4ops", "Meeting notes", "2025-10-10", "Alex to share updated chargeback spreadsheet and cost mapping by 2025-10-10"),
}
# The 2025 refresh and its author come from the runbook's own change history.
author = re.search(r"2025-11-03:.*\((.+?)\)", docs["ttl25"]["content"]).group(1)
P["ttl_new"] = (P["ttl_new"][0], author.replace(" reviewer", ""), *P["ttl_new"][2:])
for pid, (doc, _, _, text) in P.items():
    assert text in docs[doc]["content"], f"{pid}: passage is not in {doc}"

events = [json.loads(l) for l in (ROOT / "site/public/demo/canary.jsonl").read_text(encoding="utf8").splitlines() if l]
canary_steps = [e["data"]["arguments"].get("query", "") for e in events if e["event"] == "step" and e["data"]["kind"] == "tool_call"]

THREADS = [
    {"id": "arkadia", "title": "Arkadia savings estimate vs bill", "day": "Today",
     "q": "Why didn't Arkadia's savings estimate match their bill?",
     "steps": [["search", "Arkadia Finance savings estimate does not match billing"], ["lookup", "SUP-48271"], ["read", "bill"], ["read", "support"], ["read", "estimator"]],
     "a": [["They measure different things. The estimate is compute cost from telemetry. Arkadia compared it with invoice totals, which are net of credits and discounts.", ["basis"]],
           ["The rollout was partial. Caching ran on 50% of traffic for about 12 hours, so they should have seen roughly 25% of the headline number that day.", ["rollout"]],
           ["The dollar figure was also too high. Their contracted rate was missing from the price feed, so the estimator used list price.", ["fallback"]],
           ["That check doesn't happen on its own, because the first version of the estimator never reads billing tables.", ["novbill"]]]},
    {"id": "canary", "title": "Canary rollout decision", "day": "Today", "recorded": True, "seconds": 63.59,
     "q": "What did we decide about the canary rollout?",
     "steps": [["search", q] if q else ["read", "canary"] for q in canary_steps],
     "a": [["We approved a controlled canary for v2.9.3: 10% traffic in us-west-2 for internal and beta users, with a 45-minute watch and automatic rollback if errors exceed 0.5% or policy is breached.", ["can_plan"]],
           ["Global rollout stays blocked until PR #4821 merges and passes CI and verification.", ["can_block"]],
           ["The thread says the team would reconvene at 18:15 UTC to decide on widening rollout, but it doesn’t record that follow-up decision.", ["can_open"]]]},
    {"id": "ttl", "title": "Warm-pool handoff token TTL", "day": "Yesterday",
     "q": "What's the default TTL for the GPU warm-pool handoff token?",
     "steps": [["search", "default TTL for the GPU warm-pool handoff handshake token"], ["read", "ttl25"], ["read", "ttl24"]],
     "a": [["120 seconds. The 2025 runbook lowered it to make replayed tokens less useful.", ["ttl_new"]],
           ["The older runbook still says 180 seconds. It predates the November 2025 refresh, so go with 120.", ["ttl_old"]]]},
    {"id": "rotation", "title": "Trace links 404 after key rotation", "day": "Yesterday",
     "q": "Why do trace links 404 after a customer rotates their API key?",
     "steps": [["search", "trace links 404 after rotating API key in Console"], ["read", "rotate"]],
     "a": [["Rotating a key doesn't clear the old cache entries, so the Console keeps showing rows tied to the previous key.", ["rot_cache"]],
           ["SRE flushed the old cache prefix for BrightHealth AI by hand.", ["rot_flush"]],
           ["Engineering then added a temporary flag that skips the cache for any org with a rotation in the last 24 hours.", ["rot_guard"]]]},
    {"id": "gl", "title": "Billing tag to GL code mapping", "day": "Last week",
     "q": "What's the full mapping from billing_tag to GL code?",
     "steps": [["search", "billing_tag to Finance GL code mapping for chargebacks"], ["lookup", "GL code"], ["read", "ledger"], ["read", "lodestar"], ["read", "q4ops"]],
     "a": [["I couldn't find the full mapping. The ledger doc only says Finance owns it.", ["gl_owner"]],
           ["Customers can define their own tag rules under Billing mapping in Route Settings.", ["gl_rules"]],
           ["The closest lead is a chargeback spreadsheet Alex was due to share. The file itself isn't in the record, so ask Alex.", ["gl_sheet"]]]},
]
for t in THREADS:
    for _, cites in t["a"]:
        assert all(c in P for c in cites)
recorded = events[-2]["data"]["text"]
for text, _ in THREADS[1]["a"]:
    assert text in recorded, "the recorded answer must be word for word"

used = {k: {"doc": d, "who": w, "date": on, "text": t} for k, (d, w, on, t) in P.items()}
head = "// Built by build-data.py. Documents are the Redwood Inference demo corpus (EnterpriseRAG-Bench, MIT).\n"
dump = lambda v: json.dumps(v, ensure_ascii=False, indent=1)
(OUT / "data.js").write_text(f"{head}const DOCS = {dump(docs)};\nconst PASSAGES = {dump(used)};\nconst THREADS = {dump(THREADS)};\n", encoding="utf8")

NAMES = """plus search check chevron-right chevron-down arrow-up arrow-right x panel-left panel-right message-square brain bookmark plug settings
file-text folder upload users user lock globe key mic copy rotate-cw circle-alert loader-circle ellipsis sun moon square history
corner-down-right external-link clock shield-check terminal hash menu cpu star log-out inbox play server book-open database link eye git-branch""".split()
src = Path(sys.argv[1])
icons = {}
for n in NAMES:
    p = src / f"{n}.mjs"
    if not p.exists():
        p = src / f"{n}.js"
    body = p.read_text(encoding="utf8")
    alias = re.search(r"from ['\"]\./(.+?)['\"]", body)
    if "__iconNode" not in body and alias:
        body = (src / alias.group(1)).read_text(encoding="utf8")
    parts = re.findall(r'\[\s*"(path|circle|rect|line|polyline|polygon|ellipse)",\s*\{(.*?)\}\s*\]', body, re.S)
    assert parts, n
    icons[n] = "".join(f"<{tag} " + " ".join(f'{k}="{v}"' for k, v in re.findall(r'(\w+): "([^"]*)"', attrs) if k != "key") + "/>" for tag, attrs in parts)
(OUT / "icons.js").write_text("// Lucide icons (ISC)\nconst ICONS = " + json.dumps(icons, indent=1) + ";\n", encoding="utf8")
print(len(docs), "docs", len(P), "passages verified", len(icons), "icons")
