"""Studionet end-to-end run for OracleMarkets, one step per invocation.

  python e2e.py <step>    steps: create | stake_yes | stake_no | resolve | claim | show

A market whose answer is already public (Python 3.13.0 shipped on 2024-10-07) is created with a
short deadline, both sides are staked, then anyone resolves it and the winner claims.
Keys: $GL_KEY (creator / YES staker) and $GL_KEY2 (NO staker, also triggers resolve). Throwaway
studionet keys, never printed or committed. Results go to e2e-result.json.
"""
import json, os, sys, time
from pathlib import Path
from genlayer_py import create_client
from genlayer_py.chains import studionet
from eth_account import Account

HERE = Path(__file__).resolve().parent
ADDR = os.environ.get("CONTRACT") or json.loads((HERE / "deploy_receipt.json").read_text())["to_address"]
A = Account.from_key(Path(os.environ["GL_KEY"]).read_text().strip())
B = Account.from_key(Path(os.environ["GL_KEY2"]).read_text().strip())
STATE = HERE / "e2e-result.json"
state = json.loads(STATE.read_text()) if STATE.exists() else {"contract": ADDR, "yes_staker": A.address,
                                                              "no_staker": B.address, "txs": {}}

QUESTION = "Was Python 3.13.0 officially released before November 1, 2024?"
CRITERIA = ("YES if the sources show a final (not alpha, beta or release-candidate) Python 3.13.0 "
            "release dated before 2024-11-01. NO if it was released on or after that date.")
SOURCES = ["https://www.python.org/downloads/release/python-3130/", "https://peps.python.org/pep-0719/"]
GEN = 10**18


def save():
    STATE.write_text(json.dumps(state, indent=2, default=str))


def tx(name, acct, fn, args, value=0, polls=20):
    c = create_client(chain=studionet, account=acct)
    h = c.write_contract(address=ADDR, function_name=fn, args=args, value=value,
                         fees=c.estimate_transaction_fees())
    print(name, "tx", h)
    t = {}
    for _ in range(polls):
        t = json.loads(json.dumps(c.get_transaction(transaction_hash=h), default=str))
        if t.get("result_name") not in (None, "IDLE", "NO_MAJORITY") and t.get("txExecutionResultName"):
            break
        time.sleep(5)
    rec = {"hash": h, "consensus": t.get("result_name"), "exec": t.get("txExecutionResultName"),
           "status": t.get("status_name")}
    state["txs"][name] = rec
    save()
    print(name, rec)


def read(fn, args):
    return create_client(chain=studionet, account=A).read_contract(address=ADDR, function_name=fn, args=args)


step = sys.argv[1]
mid = state.get("market_id", "0")
if step == "create":
    state["market_id"] = str(read("market_count", []))
    state["deadline"] = int(time.time()) + 180
    save()
    tx("create_market", A, "create_market", [QUESTION, CRITERIA, SOURCES, state["deadline"]], polls=15)
    print(read("get_market", [state["market_id"]]))
elif step == "stake_yes":
    tx("stake_yes", A, "stake", [mid, "YES"], value=3 * GEN // 10, polls=15)
elif step == "stake_no":
    tx("stake_no", B, "stake", [mid, "NO"], value=GEN // 10, polls=15)
elif step == "resolve":
    if time.time() < state["deadline"] + 15:
        sys.exit(f"wait {int(state['deadline'] + 15 - time.time())}s more")
    tx("resolve", B, "resolve", [mid], polls=21)
    state["market"] = read("get_market", [mid]); save()
    print(json.dumps(state["market"], indent=1, default=str))
elif step == "claim":
    state["position_yes_before"] = read("get_position", [mid, A.address])
    tx("claim", A, "claim", [mid], polls=15)
    state["position_yes_after"] = read("get_position", [mid, A.address])
    state["position_no"] = read("get_position", [mid, B.address])
    save()
    print(state["position_yes_before"], state["position_yes_after"], state["position_no"])
elif step == "show":
    print(json.dumps(read("list_markets", [0, 10]), indent=1, default=str))
