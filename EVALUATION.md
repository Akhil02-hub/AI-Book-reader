# Evaluation

AI Lab lets users create labeled datasets by attaching exact expected source phrases to questions, includes an original self-authored two-question demo benchmark, and saves evaluation runs.

Retrieval runs compute Recall@K, Precision@K, MRR, binary nDCG@K, mean latency, p50, and p95 against matching user-owned chunks. Each run records the selected retriever and per-question results. Cases whose expected phrase is not present in the selected user's documents are marked unlabeled and excluded from relevance metrics.

Model comparisons run the same labeled questions and retrieved contexts through at least two installed Ollama models. They report measured latency, citations matching exact labeled source chunks, and expected-answer token coverage. Token coverage is a lexical proxy, not a correctness judgment. The application does not fabricate faithfulness or semantic answer-relevance scores; those remain unavailable without human review or a validated evaluator.
