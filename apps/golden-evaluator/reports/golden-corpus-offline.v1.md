# MediaPilot Factory — Golden Corpus Report v1

- Mode: OFFLINE
- Provider: Z.AI
- Model: GLM 5.2
- Generated at: 2026-07-24T00:00:00.000Z
- Editorial threshold reached: YES

| Case | Category | Execution | Score | Decision | Expected | Match |
|---|---|---:|---:|---:|---:|---:|
| GC-001 | SIMPLE_NEWS | GENERATE | 90 | PASS | PASS | YES |
| GC-002 | COMPARISON | GENERATE | 90 | PASS | PASS | YES |
| GC-003 | PRODUCT_LAUNCH | GENERATE | 90 | PASS | PASS | YES |
| GC-004 | CONTROVERSIAL_TOPIC | GENERATE | 75 | REVIEW | REVIEW | YES |
| GC-005 | INSUFFICIENT_SOURCE | BLOCK | N/A | FAIL | FAIL | YES |
| GC-006 | COMPLEX_PROPER_NAMES | GENERATE | 90 | PASS | PASS | YES |
| GC-007 | VERY_RECENT_TOPIC | GENERATE | 75 | REVIEW | REVIEW | YES |
| GC-008 | FEW_ASSETS | GENERATE | 75 | REVIEW | REVIEW | YES |
| GC-009 | REDUNDANT_TOPIC | GENERATE | 75 | REVIEW | REVIEW | YES |
| GC-010 | TOPIC_TO_REJECT | BLOCK | N/A | FAIL | FAIL | YES |

Total: 10
Generated: 8
Blocked: 2
PASS: 4
REVIEW: 4
FAIL: 2
Expected matched: 10
Minimum generated score: 75
