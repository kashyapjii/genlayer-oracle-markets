`deploy_studionet.py <key-file>` deploys `contracts/oracle_markets.py` to GenLayer studionet with genlayer-py and writes
`deploy_receipt.json`. `GL_KEY=<key> GL_KEY2=<key2> python e2e.py create|stake_yes|stake_no|resolve|claim|show` reproduces
the live run summarised in `e2e-result.json` (move that file away first; the script keeps its state there). Key files are
throwaway studionet keys and are git-ignored; never commit one.
