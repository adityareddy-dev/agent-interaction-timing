# Attendance and takeover · Chrome 158.0.8127.109

[Attendance discussion](https://github.com/WICG/agent-interaction-measurement/issues/1) · [80 click records](results/attendance.json)

```sh
npm ci
node --test harness/attendance.test.mjs
node harness/run-attendance.mjs > attendance.json
```

| Simulated host profile | First label | Second label | Event Timing clicks | p50 ms | p90 ms |
| --- | --- | --- | ---: | ---: | ---: |
| Attended | Attended agent | Attended agent | 20 | 40 | 56 |
| Background | Unattended agent | Unattended agent | 20 | 40 | 56 |
| Takeover | Unattended agent | Attended person | 20 | 40 | 56 |
| No signal | Unknown | Unknown | 20 | 40 | 56 |

| Label | First clicks · n / p50 / p90 ms | Second clicks · n / p50 / p90 ms |
| --- | --- | --- |
| Attended | 10 / 56 / 56 | 20 / 40 / 40 |
| Unattended | 20 / 56 / 56 | 10 / 40 / 40 |
| Unknown | 10 / 56 / 56 | 10 / 40 / 40 |

| Pooled label · unequal click order | Count | p50 ms | p90 ms |
| --- | ---: | ---: | ---: |
| Attended | 30 | 40 | 56 |
| Unattended | 30 | 56 | 56 |
| Unknown | 20 | 40 | 56 |

| Source | Observation |
| --- | --- |
| Input | 40 fresh pages, rotating order, 2 automated clicks per page, 35 ms fixture work per click |
| Page | Visible and trusted on 80/80 clicks, nonzero interaction IDs |
| Host | Actor and attendance assigned per click, including 10 simulated takeovers |
| Statistic | Nearest rank, click duration in ms, identical automated workload across labels |
