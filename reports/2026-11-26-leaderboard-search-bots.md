# Leaderboard

Games: 2268 (2268 decided, 0 capped or undecided and not rated). Rules versions: 0bc0ef15b8910a33817bd1cf5d3ac25121a0cd196689ea1f580fe4367c004358, 31c6b1cc3a0e388b7199e55139fbb4dfa2ae1aa578b6d203835a052d580f35fb, 6ac29873eea3e5f54b56f0a1b2630a30646caee9b5954f2b3d00612103bef793, 6cbd4233d83ace34b1a48509c419928a1d7bed8030b786af4ba94c634093be17, 7637c41d4322860d407ffcc2a5d2622d88afb050b009330cecbba4bb8718026f, 7a57d55598d8cf0efb73023c4d5a757b4aa655b1cafd00b8f22017c2378dd550, 7c3bf1e727c67e5ccf7630ee60cb695a56edef18b9a0dccea650366402425673, af7a1c416c2b4230f894542767c32bac022cd6408676e917241e25572662d181, b71c67e49c434133fd1ddcc91f1fb1dc98a4a60b7871bcfab4ab66520cbf1f4a, c1a42679fba2338500abb7db1bcd7db44e7cedc6c71c18ca6c001f1f83e13c9c, c655a950f1070bf14d3be7d780ba767f9f7b06be76643967b43cc71ddedec87e, f30f6883879569a775ac33bb7a52895e0e7cb504c9e79ab49f42bf48a1fb0023. LOS modes: grid. Runs: 20261125-171254-c1dd.

## Rating

Rating based on 14 of 14 scenarios (demo-armor, demo-crossroads, lma-10, lma-6, lma-7, lma-8, lma-9, sk-s19, sk-s28, sk-s29, sk-s31, sk-s33, sk-s7, sk-s8).

> **WARNING: The global Elo of greedy2, heuristic, heuristic2, heuristic2-t0, mcts2 (sims 8), mcts2 (sims 16), mcts2 (sims 32) moves by more than its bootstrap interval when the prior strength changes (ridge x0.25 to x4): the rating is dominated by the prior, not by the games.**

Anchor (Elo 1000): pass.

The Elo numbers of this report are not comparable with reports anchored on random.

| Bot | Name | Params | Elo | Elo 95% CI | Elo range, prior x0.25 to x4 | Logit r |
| --- | --- | --- | --- | --- | --- | --- |
| mcts2 (sims 32) | Heuristic 2 with turn-level search (sims 32) | v0.1-wip {"sims":32,"presets":[{"name":"default","overrides":{}},{"name":"allin","overrides":{"wPathExposure":0,"pStopThreat":1000000000,"pAllInTurns":99,"pManeuverSurplus":99,"wVetoRisk":0,"wLossRatio":0}}],"depthTurns":1,"opponentTurns":1,"exploration":1.4142135623730951,"base":{"wPathExposure":1,"wPathCover":0.5,"pStopThreat":2,"wUrgency":2,"pAllInTurns":1.5,"maxActionsPerPhase":150,"pManeuverSurplus":1.5,"pMinSupportShare":0.25,"pMinDemand":1,"pBlockerRangeFactor":2,"pVehicleRange":6,"pSpareTargets":1,"pSwitchMargin":0.2,"pCounterattackRatio":1.5,"wPreserve":1,"wFire":1,"fireEndBelow":0.3,"pDefFireEndBelow":0.15,"pDefKeepAchieved":1,"wBreak":1,"wPin":0.5,"wKill":1.2,"wBlocker":1,"wHolder":1,"wOtherTarget":0.6,"pAlreadySuppressed":0.2,"wKillVp":0.3,"wFireOpportunity":0.5,"pOrdnanceHit":0.4,"pAfvKillGivenHit":0.5,"pSuppressedThreatFactor":0.2,"pStandInFp":4,"pStandInMorale":7,"wVetoRisk":0.5,"wLossRatio":0.5,"pSecretLengthMargin":1,"pMaxTurretChanges":1,"pAfvSupportRange":5,"fixVehicleInTarget":0,"fixLosFp":0,"fixOwnMeleeFire":0,"fixSmallArmsVsVehicles":0,"fixCcAttack":0,"fixClearPosture":0,"useCcAdvance":true,"vehiclesEnter":true,"secretLengthLongest":true},"rolloutOpponent":"Heuristic 2 at its default parameters, in the opposite seat"} | 1981 | 1964 to 2116 | 1776 to 2249 | 5.648 |
| heuristic2-t0 | Heuristic 2.2 (tuned, work in progress) | v2.2-wip {"wPathExposure":0.816529503616,"wPathCover":0.896242218774,"pStopThreat":2.04652680993,"wUrgency":0.384046967585,"pAllInTurns":2.64781805355,"maxActionsPerPhase":150,"pManeuverSurplus":1.9186306929,"pMinSupportShare":0.329478015491,"pMinDemand":1,"pBlockerRangeFactor":1.23951661305,"pVehicleRange":6,"pSpareTargets":2,"pSwitchMargin":0.546275939585,"pCounterattackRatio":1.5,"wPreserve":1,"wFire":1,"fireEndBelow":0.0305654904006,"pDefFireEndBelow":0.15,"pDefKeepAchieved":1,"wBreak":0.71601721146,"wPin":0.612517311804,"wKill":2.30067250894,"wBlocker":1.67700046483,"wHolder":0.173196235058,"wOtherTarget":1.34866753269,"pAlreadySuppressed":0.353646534348,"wKillVp":0.511873668745,"wFireOpportunity":0.497572104835,"pOrdnanceHit":0.4,"pAfvKillGivenHit":0.5,"pSuppressedThreatFactor":0.2,"pStandInFp":4,"pStandInMorale":7,"wVetoRisk":1.73881044481,"wLossRatio":1.07673773683,"pSecretLengthMargin":1,"pMaxTurretChanges":1,"pAfvSupportRange":5,"fixVehicleInTarget":0,"fixLosFp":0,"fixOwnMeleeFire":0,"fixSmallArmsVsVehicles":0,"fixCcAttack":0,"fixClearPosture":0,"useCcAdvance":true,"vehiclesEnter":true,"secretLengthLongest":true} | 1973 | 1942 to 2104 | 1764 to 2249 | 5.600 |
| mcts2 (sims 8) | Heuristic 2 with turn-level search (sims 8) | v0.1-wip {"sims":8,"presets":[{"name":"default","overrides":{}},{"name":"allin","overrides":{"wPathExposure":0,"pStopThreat":1000000000,"pAllInTurns":99,"pManeuverSurplus":99,"wVetoRisk":0,"wLossRatio":0}}],"depthTurns":1,"opponentTurns":1,"exploration":1.4142135623730951,"base":{"wPathExposure":1,"wPathCover":0.5,"pStopThreat":2,"wUrgency":2,"pAllInTurns":1.5,"maxActionsPerPhase":150,"pManeuverSurplus":1.5,"pMinSupportShare":0.25,"pMinDemand":1,"pBlockerRangeFactor":2,"pVehicleRange":6,"pSpareTargets":1,"pSwitchMargin":0.2,"pCounterattackRatio":1.5,"wPreserve":1,"wFire":1,"fireEndBelow":0.3,"pDefFireEndBelow":0.15,"pDefKeepAchieved":1,"wBreak":1,"wPin":0.5,"wKill":1.2,"wBlocker":1,"wHolder":1,"wOtherTarget":0.6,"pAlreadySuppressed":0.2,"wKillVp":0.3,"wFireOpportunity":0.5,"pOrdnanceHit":0.4,"pAfvKillGivenHit":0.5,"pSuppressedThreatFactor":0.2,"pStandInFp":4,"pStandInMorale":7,"wVetoRisk":0.5,"wLossRatio":0.5,"pSecretLengthMargin":1,"pMaxTurretChanges":1,"pAfvSupportRange":5,"fixVehicleInTarget":0,"fixLosFp":0,"fixOwnMeleeFire":0,"fixSmallArmsVsVehicles":0,"fixCcAttack":0,"fixClearPosture":0,"useCcAdvance":true,"vehiclesEnter":true,"secretLengthLongest":true},"rolloutOpponent":"Heuristic 2 at its default parameters, in the opposite seat"} | 1970 | 1942 to 2083 | 1760 to 2244 | 5.582 |
| mcts2 (sims 16) | Heuristic 2 with turn-level search (sims 16) | v0.1-wip {"sims":16,"presets":[{"name":"default","overrides":{}},{"name":"allin","overrides":{"wPathExposure":0,"pStopThreat":1000000000,"pAllInTurns":99,"pManeuverSurplus":99,"wVetoRisk":0,"wLossRatio":0}}],"depthTurns":1,"opponentTurns":1,"exploration":1.4142135623730951,"base":{"wPathExposure":1,"wPathCover":0.5,"pStopThreat":2,"wUrgency":2,"pAllInTurns":1.5,"maxActionsPerPhase":150,"pManeuverSurplus":1.5,"pMinSupportShare":0.25,"pMinDemand":1,"pBlockerRangeFactor":2,"pVehicleRange":6,"pSpareTargets":1,"pSwitchMargin":0.2,"pCounterattackRatio":1.5,"wPreserve":1,"wFire":1,"fireEndBelow":0.3,"pDefFireEndBelow":0.15,"pDefKeepAchieved":1,"wBreak":1,"wPin":0.5,"wKill":1.2,"wBlocker":1,"wHolder":1,"wOtherTarget":0.6,"pAlreadySuppressed":0.2,"wKillVp":0.3,"wFireOpportunity":0.5,"pOrdnanceHit":0.4,"pAfvKillGivenHit":0.5,"pSuppressedThreatFactor":0.2,"pStandInFp":4,"pStandInMorale":7,"wVetoRisk":0.5,"wLossRatio":0.5,"pSecretLengthMargin":1,"pMaxTurretChanges":1,"pAfvSupportRange":5,"fixVehicleInTarget":0,"fixLosFp":0,"fixOwnMeleeFire":0,"fixSmallArmsVsVehicles":0,"fixCcAttack":0,"fixClearPosture":0,"useCcAdvance":true,"vehiclesEnter":true,"secretLengthLongest":true},"rolloutOpponent":"Heuristic 2 at its default parameters, in the opposite seat"} | 1947 | 1919 to 2094 | 1746 to 2209 | 5.451 |
| heuristic2 | Heuristic 2.1 (maneuver-first, defender fix) | v2.1 {"wPathExposure":1,"wPathCover":0.5,"pStopThreat":2,"wUrgency":2,"pAllInTurns":1.5,"maxActionsPerPhase":150,"pManeuverSurplus":1.5,"pMinSupportShare":0.25,"pMinDemand":1,"pBlockerRangeFactor":2,"pVehicleRange":6,"pSpareTargets":1,"pSwitchMargin":0.2,"pCounterattackRatio":1.5,"wPreserve":1,"wFire":1,"fireEndBelow":0.3,"pDefFireEndBelow":0.15,"pDefKeepAchieved":1,"wBreak":1,"wPin":0.5,"wKill":1.2,"wBlocker":1,"wHolder":1,"wOtherTarget":0.6,"pAlreadySuppressed":0.2,"wKillVp":0.3,"wFireOpportunity":0.5,"pOrdnanceHit":0.4,"pAfvKillGivenHit":0.5,"pSuppressedThreatFactor":0.2,"pStandInFp":4,"pStandInMorale":7,"wVetoRisk":0.5,"wLossRatio":0.5,"pSecretLengthMargin":1,"pMaxTurretChanges":1,"pAfvSupportRange":5,"fixVehicleInTarget":0,"fixLosFp":0,"fixOwnMeleeFire":0,"fixSmallArmsVsVehicles":0,"fixCcAttack":0,"fixClearPosture":0,"useCcAdvance":true,"vehiclesEnter":true,"secretLengthLongest":true} | 1916 | 1881 to 2047 | 1715 to 2182 | 5.270 |
| greedy2 | Greedy search over Heuristic 2 | v0.1-wip {"k":3,"base":{"wPathExposure":1,"wPathCover":0.5,"pStopThreat":2,"wUrgency":2,"pAllInTurns":1.5,"maxActionsPerPhase":150,"pManeuverSurplus":1.5,"pMinSupportShare":0.25,"pMinDemand":1,"pBlockerRangeFactor":2,"pVehicleRange":6,"pSpareTargets":1,"pSwitchMargin":0.2,"pCounterattackRatio":1.5,"wPreserve":1,"wFire":1,"fireEndBelow":0.3,"pDefFireEndBelow":0.15,"pDefKeepAchieved":1,"wBreak":1,"wPin":0.5,"wKill":1.2,"wBlocker":1,"wHolder":1,"wOtherTarget":0.6,"pAlreadySuppressed":0.2,"wKillVp":0.3,"wFireOpportunity":0.5,"pOrdnanceHit":0.4,"pAfvKillGivenHit":0.5,"pSuppressedThreatFactor":0.2,"pStandInFp":4,"pStandInMorale":7,"wVetoRisk":0.5,"wLossRatio":0.5,"pSecretLengthMargin":1,"pMaxTurretChanges":1,"pAfvSupportRange":5,"fixVehicleInTarget":0,"fixLosFp":0,"fixOwnMeleeFire":0,"fixSmallArmsVsVehicles":0,"fixCcAttack":0,"fixClearPosture":0,"useCcAdvance":true,"vehiclesEnter":true,"secretLengthLongest":true}} | 1852 | 1825 to 1967 | 1658 to 2110 | 4.906 |
| heuristic | Heuristic R1 | v1.0 {"wObjective":1,"wFire":0.6,"wCover":0.3,"wExposure":0.4,"wCohesion":0.2,"endBelow":0,"maxActionsPerPhase":150} | 1553 | 1509 to 1654 | 1426 to 1718 | 3.185 |
| random | Random legal moves | v1 {} | 1223 | 1162 to 1302 | 1168 to 1299 | 1.284 |
| pass | Passive (ends every phase) | v1 {} | 1000 | 1000 to 1000 | 1000 to 1000 | 0.000 |

## Rating by scenario and side

| Scenario | Bot | Side | Elo | Elo 95% CI | Note |
| --- | --- | --- | --- | --- | --- |
| demo-armor | greedy2 | am | 1929 | 1702 to 2216 |  |
| demo-armor | greedy2 | ge | 1884 | 1709 to 2200 |  |
| demo-armor | heuristic | am | 1325 | 1141 to 1500 |  |
| demo-armor | heuristic | ge | 1351 | 1150 to 1563 |  |
| demo-armor | heuristic2 | am | 1842 | 1663 to 2131 |  |
| demo-armor | heuristic2 | ge | 1815 | 1678 to 2053 |  |
| demo-armor | heuristic2-t0 | am | 1952 | 1779 to 2164 |  |
| demo-armor | heuristic2-t0 | ge | 2053 | 1861 to 2394 |  |
| demo-armor | mcts2 (sims 8) | am | 1952 | 1833 to 2171 |  |
| demo-armor | mcts2 (sims 8) | ge | 2053 | 1926 to 2360 |  |
| demo-armor | mcts2 (sims 16) | am | 2270 | 2121 to 2585 |  |
| demo-armor | mcts2 (sims 16) | ge | 2080 | 1977 to 2356 |  |
| demo-armor | mcts2 (sims 32) | am | 2272 | 2147 to 2532 |  |
| demo-armor | mcts2 (sims 32) | ge | 2084 | 1922 to 2345 |  |
| demo-armor | pass | am | 756 | 632 to 882 |  |
| demo-armor | pass | ge | 792 | 626 to 994 |  |
| demo-armor | random | am | 1116 | 946 to 1332 |  |
| demo-armor | random | ge | 1302 | 1143 to 1483 |  |
| demo-crossroads | greedy2 | am | 1872 | 1771 to 2105 |  |
| demo-crossroads | greedy2 | ge | 1777 | 1601 to 2009 |  |
| demo-crossroads | heuristic | am | 1333 | 1109 to 1513 |  |
| demo-crossroads | heuristic | ge | 1557 | 1396 to 1757 |  |
| demo-crossroads | heuristic2 | am | 1923 | 1759 to 2171 |  |
| demo-crossroads | heuristic2 | ge | 1847 | 1709 to 2139 |  |
| demo-crossroads | heuristic2-t0 | am | 1929 | 1794 to 2156 |  |
| demo-crossroads | heuristic2-t0 | ge | 1911 | 1734 to 2227 |  |
| demo-crossroads | mcts2 (sims 8) | am | 2237 | 2109 to 2485 |  |
| demo-crossroads | mcts2 (sims 8) | ge | 1869 | 1753 to 2167 |  |
| demo-crossroads | mcts2 (sims 16) | am | 1925 | 1817 to 2230 |  |
| demo-crossroads | mcts2 (sims 16) | ge | 1849 | 1697 to 2184 |  |
| demo-crossroads | mcts2 (sims 32) | am | 2238 | 2112 to 2498 |  |
| demo-crossroads | mcts2 (sims 32) | ge | 1870 | 1723 to 2187 |  |
| demo-crossroads | pass | am | 927 | 777 to 1021 |  |
| demo-crossroads | pass | ge | 1238 | 999 to 1411 |  |
| demo-crossroads | random | am | 1030 | 843 to 1233 |  |
| demo-crossroads | random | ge | 1496 | 1132 to 1772 |  |
| lma-10 | greedy2 | br | 1555 | 1440 to 1763 |  |
| lma-10 | greedy2 | ge | 1804 | 1613 to 2025 |  |
| lma-10 | heuristic | br | 1477 | 1403 to 1711 |  |
| lma-10 | heuristic | ge | 1751 | 1596 to 1992 |  |
| lma-10 | heuristic2 | br | 1735 | 1580 to 1957 |  |
| lma-10 | heuristic2 | ge | 1840 | 1668 to 2086 |  |
| lma-10 | heuristic2-t0 | br | 2465 | 2311 to 2725 |  |
| lma-10 | heuristic2-t0 | ge | 1980 | 1707 to 2418 |  |
| lma-10 | mcts2 (sims 8) | br | 2067 | 1892 to 2313 |  |
| lma-10 | mcts2 (sims 8) | ge | 1904 | 1715 to 2257 |  |
| lma-10 | mcts2 (sims 16) | br | 1861 | 1629 to 2152 |  |
| lma-10 | mcts2 (sims 16) | ge | 1865 | 1675 to 2134 |  |
| lma-10 | mcts2 (sims 32) | br | 1971 | 1761 to 2233 |  |
| lma-10 | mcts2 (sims 32) | ge | 1889 | 1723 to 2193 |  |
| lma-10 | pass | br | 1105 | 1003 to 1232 |  |
| lma-10 | pass | ge | 1214 | 976 to 1442 |  |
| lma-10 | random | br | 1180 | 1039 to 1296 |  |
| lma-10 | random | ge | 1167 | 925 to 1330 |  |
| lma-6 | greedy2 | br | 1660 | 1551 to 1827 |  |
| lma-6 | greedy2 | ge | 2012 | 1905 to 2236 |  |
| lma-6 | heuristic | br | 1335 | 1231 to 1632 |  |
| lma-6 | heuristic | ge | 1951 | 1793 to 2158 |  |
| lma-6 | heuristic2 | br | 1817 | 1639 to 2047 |  |
| lma-6 | heuristic2 | ge | 1714 | 1576 to 1993 |  |
| lma-6 | heuristic2-t0 | br | 2102 | 1953 to 2339 |  |
| lma-6 | heuristic2-t0 | ge | 1876 | 1674 to 2251 |  |
| lma-6 | mcts2 (sims 8) | br | 2232 | 2120 to 2443 |  |
| lma-6 | mcts2 (sims 8) | ge | 1743 | 1576 to 2008 |  |
| lma-6 | mcts2 (sims 16) | br | 2048 | 1893 to 2288 |  |
| lma-6 | mcts2 (sims 16) | ge | 1730 | 1548 to 2025 |  |
| lma-6 | mcts2 (sims 32) | br | 2050 | 1905 to 2290 |  |
| lma-6 | mcts2 (sims 32) | ge | 1732 | 1548 to 1990 |  |
| lma-6 | pass | br | 981 | 826 to 1072 |  |
| lma-6 | pass | ge | 1085 | 896 to 1197 |  |
| lma-6 | random | br | 1189 | 1091 to 1383 |  |
| lma-6 | random | ge | 1571 | 1296 to 1800 |  |
| lma-7 | greedy2 | br | 1801 | 1687 to 2010 |  |
| lma-7 | greedy2 | ge | 1889 | 1840 to 2005 |  |
| lma-7 | heuristic | br | 2096 | 1733 to 2351 |  |
| lma-7 | heuristic | ge | 1888 | 1759 to 2025 |  |
| lma-7 | heuristic2 | br | 1820 | 1693 to 2029 |  |
| lma-7 | heuristic2 | ge | 1917 | 1864 to 2042 |  |
| lma-7 | heuristic2-t0 | br | 1836 | 1742 to 2058 |  |
| lma-7 | heuristic2-t0 | ge | 1944 | 1919 to 2077 |  |
| lma-7 | mcts2 (sims 8) | br | 1835 | 1740 to 2044 |  |
| lma-7 | mcts2 (sims 8) | ge | 1942 | 1903 to 2069 |  |
| lma-7 | mcts2 (sims 16) | br | 1829 | 1743 to 2029 |  |
| lma-7 | mcts2 (sims 16) | ge | 1931 | 1889 to 2059 |  |
| lma-7 | mcts2 (sims 32) | br | 1839 | 1758 to 2066 |  |
| lma-7 | mcts2 (sims 32) | ge | 1948 | 1918 to 2101 |  |
| lma-7 | pass | br | 803 | 734 to 888 |  |
| lma-7 | pass | ge | 620 | 493 to 777 |  |
| lma-7 | random | br | 1556 | 1142 to 1976 |  |
| lma-7 | random | ge | 1336 | 1245 to 1550 |  |
| lma-8 | greedy2 | br | 1639 | 1499 to 1928 |  |
| lma-8 | greedy2 | ge | 1911 | 1808 to 2056 |  |
| lma-8 | heuristic | br | 1400 | 1325 to 1643 |  |
| lma-8 | heuristic | ge | 1798 | 1671 to 1946 |  |
| lma-8 | heuristic2 | br | 2303 | 2138 to 2501 |  |
| lma-8 | heuristic2 | ge | 1840 | 1677 to 2239 |  |
| lma-8 | heuristic2-t0 | br | 2094 | 1995 to 2282 |  |
| lma-8 | heuristic2-t0 | ge | 2082 | 2030 to 2218 |  |
| lma-8 | mcts2 (sims 8) | br | 1945 | 1731 to 2180 |  |
| lma-8 | mcts2 (sims 8) | ge | 2030 | 1913 to 2168 |  |
| lma-8 | mcts2 (sims 16) | br | 1941 | 1820 to 2188 |  |
| lma-8 | mcts2 (sims 16) | ge | 2022 | 1949 to 2165 |  |
| lma-8 | mcts2 (sims 32) | br | 2058 | 1959 to 2302 |  |
| lma-8 | mcts2 (sims 32) | ge | 1806 | 1651 to 2195 |  |
| lma-8 | pass | br | 921 | 844 to 984 |  |
| lma-8 | pass | ge | 837 | 690 to 944 |  |
| lma-8 | random | br | 1114 | 1037 to 1233 |  |
| lma-8 | random | ge | 1090 | 913 to 1239 |  |
| lma-9 | greedy2 | br | 2097 | 1994 to 2249 |  |
| lma-9 | greedy2 | ge | 1962 | 1853 to 2116 |  |
| lma-9 | heuristic | br | 1796 | 1578 to 1997 |  |
| lma-9 | heuristic | ge | 1316 | 1263 to 1648 |  |
| lma-9 | heuristic2 | br | 1823 | 1579 to 2220 |  |
| lma-9 | heuristic2 | ge | 2245 | 2049 to 2442 |  |
| lma-9 | heuristic2-t0 | br | 1984 | 1762 to 2389 |  |
| lma-9 | heuristic2-t0 | ge | 2325 | 2133 to 2605 |  |
| lma-9 | mcts2 (sims 8) | br | 1925 | 1756 to 2219 |  |
| lma-9 | mcts2 (sims 8) | ge | 1955 | 1857 to 2107 |  |
| lma-9 | mcts2 (sims 16) | br | 1902 | 1733 to 2166 |  |
| lma-9 | mcts2 (sims 16) | ge | 1811 | 1680 to 2035 |  |
| lma-9 | mcts2 (sims 32) | br | 1907 | 1768 to 2187 |  |
| lma-9 | mcts2 (sims 32) | ge | 1817 | 1699 to 2033 |  |
| lma-9 | pass | br | 883 | 747 to 1006 |  |
| lma-9 | pass | ge | 915 | 829 to 983 |  |
| lma-9 | random | br | 1096 | 903 to 1248 |  |
| lma-9 | random | ge | 1070 | 979 to 1183 |  |
| sk-s19 | greedy2 | am | 2081 | 1953 to 2317 |  |
| sk-s19 | greedy2 | ge | 1707 | 1568 to 1956 |  |
| sk-s19 | heuristic | am | 1276 | 1197 to 1462 |  |
| sk-s19 | heuristic | ge | 1863 | 1722 to 2083 |  |
| sk-s19 | heuristic2 | am | 1920 | 1778 to 2133 |  |
| sk-s19 | heuristic2 | ge | 1756 | 1662 to 1989 |  |
| sk-s19 | heuristic2-t0 | am | 1967 | 1866 to 2260 |  |
| sk-s19 | heuristic2-t0 | ge | 1866 | 1741 to 2074 |  |
| sk-s19 | mcts2 (sims 8) | am | 2003 | 1888 to 2220 |  |
| sk-s19 | mcts2 (sims 8) | ge | 1762 | 1619 to 2028 |  |
| sk-s19 | mcts2 (sims 16) | am | 1962 | 1836 to 2143 |  |
| sk-s19 | mcts2 (sims 16) | ge | 1759 | 1574 to 1979 |  |
| sk-s19 | mcts2 (sims 32) | am | 2004 | 1873 to 2219 |  |
| sk-s19 | mcts2 (sims 32) | ge | 1763 | 1643 to 1988 |  |
| sk-s19 | pass | am | 1018 | 911 to 1099 |  |
| sk-s19 | pass | ge | 1257 | 1135 to 1350 |  |
| sk-s19 | random | am | 1182 | 1110 to 1350 |  |
| sk-s19 | random | ge | 1682 | 1474 to 1866 |  |
| sk-s28 | greedy2 | ge | 1631 | 1506 to 1829 |  |
| sk-s28 | greedy2 | ru | 1721 | 1556 to 2020 |  |
| sk-s28 | heuristic | ge | 1302 | 1196 to 1489 |  |
| sk-s28 | heuristic | ru | 1351 | 1179 to 1603 |  |
| sk-s28 | heuristic2 | ge | 2046 | 1856 to 2316 |  |
| sk-s28 | heuristic2 | ru | 2045 | 1984 to 2223 |  |
| sk-s28 | heuristic2-t0 | ge | 2053 | 1872 to 2301 |  |
| sk-s28 | heuristic2-t0 | ru | 2067 | 2004 to 2242 |  |
| sk-s28 | mcts2 (sims 8) | ge | 2146 | 1960 to 2443 |  |
| sk-s28 | mcts2 (sims 8) | ru | 2099 | 2031 to 2281 |  |
| sk-s28 | mcts2 (sims 16) | ge | 2025 | 1913 to 2266 |  |
| sk-s28 | mcts2 (sims 16) | ru | 1795 | 1554 to 2170 |  |
| sk-s28 | mcts2 (sims 32) | ge | 2054 | 1883 to 2317 |  |
| sk-s28 | mcts2 (sims 32) | ru | 2070 | 2000 to 2245 |  |
| sk-s28 | pass | ge | 940 | 883 to 1005 |  |
| sk-s28 | pass | ru | 879 | 750 to 995 |  |
| sk-s28 | random | ge | 1217 | 1136 to 1400 |  |
| sk-s28 | random | ru | 1387 | 1217 to 1663 |  |
| sk-s29 | greedy2 | am | 1761 | 1695 to 1896 |  |
| sk-s29 | greedy2 | ge | 1960 | 1776 to 2205 |  |
| sk-s29 | heuristic | am | 1259 | 1142 to 1492 |  |
| sk-s29 | heuristic | ge | 1824 | 1613 to 2145 |  |
| sk-s29 | heuristic2 | am | 2290 | 2190 to 2549 |  |
| sk-s29 | heuristic2 | ge | 1779 | 1666 to 2098 |  |
| sk-s29 | heuristic2-t0 | am | 1873 | 1762 to 2115 |  |
| sk-s29 | heuristic2-t0 | ge | 2237 | 2140 to 2406 |  |
| sk-s29 | mcts2 (sims 8) | am | 2034 | 1887 to 2206 |  |
| sk-s29 | mcts2 (sims 8) | ge | 1767 | 1649 to 2056 |  |
| sk-s29 | mcts2 (sims 16) | am | 2033 | 1820 to 2279 |  |
| sk-s29 | mcts2 (sims 16) | ge | 1765 | 1595 to 2009 |  |
| sk-s29 | mcts2 (sims 32) | am | 2139 | 2035 to 2387 |  |
| sk-s29 | mcts2 (sims 32) | ge | 1774 | 1608 to 2053 |  |
| sk-s29 | pass | am | 959 | 856 to 1043 |  |
| sk-s29 | pass | ge | 1084 | 922 to 1174 |  |
| sk-s29 | random | am | 1067 | 956 to 1268 |  |
| sk-s29 | random | ge | 1225 | 1013 to 1449 |  |
| sk-s31 | greedy2 | am | 2022 | 1894 to 2184 |  |
| sk-s31 | greedy2 | it | 2172 | 1868 to 2406 |  |
| sk-s31 | heuristic | am | 1528 | 1356 to 1792 |  |
| sk-s31 | heuristic | it | 1415 | 1320 to 1640 |  |
| sk-s31 | heuristic2 | am | 1832 | 1778 to 1977 |  |
| sk-s31 | heuristic2 | it | 1572 | 1488 to 1861 |  |
| sk-s31 | heuristic2-t0 | am | 1854 | 1805 to 2002 |  |
| sk-s31 | heuristic2-t0 | it | 1588 | 1489 to 1881 |  |
| sk-s31 | mcts2 (sims 8) | am | 2028 | 1961 to 2179 |  |
| sk-s31 | mcts2 (sims 8) | it | 2068 | 1934 to 2308 |  |
| sk-s31 | mcts2 (sims 16) | am | 2017 | 1971 to 2177 |  |
| sk-s31 | mcts2 (sims 16) | it | 2064 | 1920 to 2315 |  |
| sk-s31 | mcts2 (sims 32) | am | 2033 | 1955 to 2194 |  |
| sk-s31 | mcts2 (sims 32) | it | 2070 | 1892 to 2339 |  |
| sk-s31 | pass | am | 857 | 754 to 968 |  |
| sk-s31 | pass | it | 946 | 901 to 1010 |  |
| sk-s31 | random | am | 1243 | 1050 to 1498 |  |
| sk-s31 | random | it | 1521 | 1133 to 1806 |  |
| sk-s33 | greedy2 | al | 1989 | 1830 to 2218 |  |
| sk-s33 | greedy2 | ge | 1771 | 1570 to 1967 |  |
| sk-s33 | heuristic | al | 1505 | 1338 to 1668 |  |
| sk-s33 | heuristic | ge | 1343 | 1278 to 1469 |  |
| sk-s33 | heuristic2 | al | 1749 | 1605 to 2035 |  |
| sk-s33 | heuristic2 | ge | 1921 | 1777 to 2133 |  |
| sk-s33 | heuristic2-t0 | al | 1667 | 1505 to 1923 |  |
| sk-s33 | heuristic2-t0 | ge | 1595 | 1461 to 1816 |  |
| sk-s33 | mcts2 (sims 8) | al | 1629 | 1450 to 1876 |  |
| sk-s33 | mcts2 (sims 8) | ge | 2007 | 1920 to 2290 |  |
| sk-s33 | mcts2 (sims 16) | al | 1766 | 1611 to 2038 |  |
| sk-s33 | mcts2 (sims 16) | ge | 2138 | 2031 to 2333 |  |
| sk-s33 | mcts2 (sims 32) | al | 1765 | 1643 to 2048 |  |
| sk-s33 | mcts2 (sims 32) | ge | 2097 | 1959 to 2341 |  |
| sk-s33 | pass | al | 1863 | 1637 to 2088 |  |
| sk-s33 | pass | ge | 1294 | 1232 to 1398 |  |
| sk-s33 | random | al | 1480 | 1309 to 1760 |  |
| sk-s33 | random | ge | 1247 | 1163 to 1387 |  |
| sk-s7 | greedy2 | am | 1983 | 1788 to 2219 |  |
| sk-s7 | greedy2 | ge | 1875 | 1690 to 2181 |  |
| sk-s7 | heuristic | am | 1358 | 1215 to 1653 |  |
| sk-s7 | heuristic | ge | 1688 | 1543 to 1871 |  |
| sk-s7 | heuristic2 | am | 2484 | 2387 to 2708 |  |
| sk-s7 | heuristic2 | ge | 2095 | 1895 to 2399 |  |
| sk-s7 | heuristic2-t0 | am | 2107 | 1881 to 2350 |  |
| sk-s7 | heuristic2-t0 | ge | 1903 | 1681 to 2302 |  |
| sk-s7 | mcts2 (sims 8) | am | 1877 | 1784 to 2019 |  |
| sk-s7 | mcts2 (sims 8) | ge | 2009 | 1842 to 2223 |  |
| sk-s7 | mcts2 (sims 16) | am | 1873 | 1824 to 2047 |  |
| sk-s7 | mcts2 (sims 16) | ge | 2005 | 1884 to 2233 |  |
| sk-s7 | mcts2 (sims 32) | am | 1879 | 1819 to 2061 |  |
| sk-s7 | mcts2 (sims 32) | ge | 2011 | 1864 to 2256 |  |
| sk-s7 | pass | am | 904 | 829 to 981 |  |
| sk-s7 | pass | ge | 956 | 771 to 1066 |  |
| sk-s7 | random | am | 949 | 872 to 1088 |  |
| sk-s7 | random | ge | 873 | 752 to 1033 |  |
| sk-s8 | greedy2 | am | 1642 | 1491 to 1876 |  |
| sk-s8 | greedy2 | ge | 1782 | 1676 to 1986 |  |
| sk-s8 | heuristic | am | 1517 | 1422 to 1631 |  |
| sk-s8 | heuristic | ge | 1906 | 1596 to 2150 |  |
| sk-s8 | heuristic2 | am | 1740 | 1547 to 1930 |  |
| sk-s8 | heuristic2 | ge | 1949 | 1800 to 2137 |  |
| sk-s8 | heuristic2-t0 | am | 2055 | 1928 to 2289 |  |
| sk-s8 | heuristic2-t0 | ge | 1900 | 1737 to 2193 |  |
| sk-s8 | mcts2 (sims 8) | am | 2153 | 2045 to 2410 |  |
| sk-s8 | mcts2 (sims 8) | ge | 1907 | 1774 to 2155 |  |
| sk-s8 | mcts2 (sims 16) | am | 2354 | 2275 to 2588 |  |
| sk-s8 | mcts2 (sims 16) | ge | 1920 | 1849 to 2135 |  |
| sk-s8 | mcts2 (sims 32) | am | 2364 | 2229 to 2639 |  |
| sk-s8 | mcts2 (sims 32) | ge | 1999 | 1855 to 2283 |  |
| sk-s8 | pass | am | 768 | 658 to 908 |  |
| sk-s8 | pass | ge | 1005 | 883 to 1107 |  |
| sk-s8 | random | am | 823 | 730 to 1036 |  |
| sk-s8 | random | ge | 1046 | 913 to 1164 |  |

## Attack leaderboard

| Bot | Name | Elo vs pass | Elo 95% CI | Elo range, prior x0.25 to x4 | Scenarios | Note |
| --- | --- | --- | --- | --- | --- | --- |
| mcts2 (sims 32) | Heuristic 2 with turn-level search (sims 32) | 2115 | 2086 to 2244 | 1849 to 2446 | 14 |  |
| mcts2 (sims 8) | Heuristic 2 with turn-level search (sims 8) | 2091 | 2063 to 2215 | 1828 to 2420 | 14 |  |
| mcts2 (sims 16) | Heuristic 2 with turn-level search (sims 16) | 2064 | 2026 to 2207 | 1810 to 2382 | 14 |  |
| heuristic2-t0 | Heuristic 2.2 (tuned, work in progress) | 2050 | 2020 to 2186 | 1802 to 2375 | 14 |  |
| heuristic2 | Heuristic 2.1 (maneuver-first, defender fix) | 2030 | 1983 to 2161 | 1774 to 2364 | 14 |  |
| greedy2 | Greedy search over Heuristic 2 | 1873 | 1827 to 1988 | 1667 to 2151 | 14 |  |
| heuristic | Heuristic R1 | 1465 | 1422 to 1579 | 1381 to 1574 | 14 |  |
| random | Random legal moves | 1216 | 1143 to 1296 | 1163 to 1287 | 14 |  |
| pass | Passive (ends every phase) | 1000 | — | — | 14 |  |

## Defence leaderboard

| Bot | Name | Elo vs pass | Elo 95% CI | Elo range, prior x0.25 to x4 | Scenarios | Note |
| --- | --- | --- | --- | --- | --- | --- |
| heuristic2-t0 | Heuristic 2.2 (tuned, work in progress) | 1911 | 1883 to 2046 | 1737 to 2143 | 14 |  |
| mcts2 (sims 8) | Heuristic 2 with turn-level search (sims 8) | 1864 | 1828 to 1999 | 1704 to 2088 | 14 |  |
| mcts2 (sims 32) | Heuristic 2 with turn-level search (sims 32) | 1863 | 1843 to 2012 | 1715 to 2072 | 14 |  |
| greedy2 | Greedy search over Heuristic 2 | 1847 | 1811 to 1976 | 1660 to 2089 | 14 |  |
| mcts2 (sims 16) | Heuristic 2 with turn-level search (sims 16) | 1846 | 1812 to 2018 | 1695 to 2056 | 14 |  |
| heuristic2 | Heuristic 2.1 (maneuver-first, defender fix) | 1817 | 1772 to 1966 | 1669 to 2020 | 14 |  |
| heuristic | Heuristic R1 | 1656 | 1608 to 1758 | 1483 to 1882 | 14 |  |
| random | Random legal moves | 1244 | 1187 to 1342 | 1184 to 1330 | 14 |  |
| pass | Passive (ends every phase) | 1000 | — | — | 14 |  |

## Per-(scenario, side) ratings relative to pass

| Scenario | Bot | Side | Elo vs pass | Elo 95% CI | Note |
| --- | --- | --- | --- | --- | --- |
| demo-armor | greedy2 | am | 2173 | 1959 to 2484 |  |
| demo-armor | greedy2 | ge | 2092 | 1771 to 2505 |  |
| demo-armor | heuristic | am | 1569 | 1273 to 1767 |  |
| demo-armor | heuristic | ge | 1559 | 1229 to 1797 |  |
| demo-armor | heuristic2 | am | 2085 | 1859 to 2393 |  |
| demo-armor | heuristic2 | ge | 2023 | 1771 to 2295 |  |
| demo-armor | heuristic2-t0 | am | 2195 | 1996 to 2443 |  |
| demo-armor | heuristic2-t0 | ge | 2261 | 1983 to 2677 |  |
| demo-armor | mcts2 (sims 8) | am | 2195 | 2001 to 2458 |  |
| demo-armor | mcts2 (sims 8) | ge | 2261 | 2071 to 2616 |  |
| demo-armor | mcts2 (sims 16) | am | 2514 | 2274 to 2826 |  |
| demo-armor | mcts2 (sims 16) | ge | 2288 | 2083 to 2647 |  |
| demo-armor | mcts2 (sims 32) | am | 2516 | 2312 to 2823 |  |
| demo-armor | mcts2 (sims 32) | ge | 2291 | 2102 to 2619 |  |
| demo-armor | pass | am | 1000 | — |  |
| demo-armor | pass | ge | 1000 | — |  |
| demo-armor | random | am | 1359 | 1102 to 1622 |  |
| demo-armor | random | ge | 1510 | 1191 to 1762 |  |
| demo-crossroads | greedy2 | am | 1945 | 1807 to 2268 |  |
| demo-crossroads | greedy2 | ge | 1539 | 1300 to 1915 |  |
| demo-crossroads | heuristic | am | 1407 | 1163 to 1663 |  |
| demo-crossroads | heuristic | ge | 1319 | 1109 to 1620 |  |
| demo-crossroads | heuristic2 | am | 1997 | 1801 to 2385 |  |
| demo-crossroads | heuristic2 | ge | 1609 | 1400 to 1980 |  |
| demo-crossroads | heuristic2-t0 | am | 2002 | 1866 to 2348 |  |
| demo-crossroads | heuristic2-t0 | ge | 1673 | 1421 to 2121 |  |
| demo-crossroads | mcts2 (sims 8) | am | 2311 | 2150 to 2667 |  |
| demo-crossroads | mcts2 (sims 8) | ge | 1631 | 1462 to 2084 |  |
| demo-crossroads | mcts2 (sims 16) | am | 1998 | 1839 to 2314 |  |
| demo-crossroads | mcts2 (sims 16) | ge | 1611 | 1454 to 2021 |  |
| demo-crossroads | mcts2 (sims 32) | am | 2312 | 2183 to 2672 |  |
| demo-crossroads | mcts2 (sims 32) | ge | 1631 | 1397 to 2048 |  |
| demo-crossroads | pass | am | 1000 | — |  |
| demo-crossroads | pass | ge | 1000 | — |  |
| demo-crossroads | random | am | 1103 | 941 to 1402 |  |
| demo-crossroads | random | ge | 1258 | 902 to 1738 |  |
| lma-10 | greedy2 | br | 1450 | 1349 to 1691 |  |
| lma-10 | greedy2 | ge | 1590 | 1332 to 1900 |  |
| lma-10 | heuristic | br | 1372 | 1257 to 1625 |  |
| lma-10 | heuristic | ge | 1537 | 1256 to 1912 |  |
| lma-10 | heuristic2 | br | 1630 | 1438 to 1889 |  |
| lma-10 | heuristic2 | ge | 1626 | 1355 to 1953 |  |
| lma-10 | heuristic2-t0 | br | 2359 | 2196 to 2650 |  |
| lma-10 | heuristic2-t0 | ge | 1765 | 1341 to 2384 |  |
| lma-10 | mcts2 (sims 8) | br | 1962 | 1804 to 2235 |  |
| lma-10 | mcts2 (sims 8) | ge | 1690 | 1437 to 2141 |  |
| lma-10 | mcts2 (sims 16) | br | 1756 | 1527 to 2092 |  |
| lma-10 | mcts2 (sims 16) | ge | 1651 | 1343 to 2072 |  |
| lma-10 | mcts2 (sims 32) | br | 1866 | 1585 to 2165 |  |
| lma-10 | mcts2 (sims 32) | ge | 1675 | 1324 to 2131 |  |
| lma-10 | pass | br | 1000 | — |  |
| lma-10 | pass | ge | 1000 | — |  |
| lma-10 | random | br | 1074 | 919 to 1238 |  |
| lma-10 | random | ge | 952 | 643 to 1284 |  |
| lma-6 | greedy2 | br | 1679 | 1520 to 1867 |  |
| lma-6 | greedy2 | ge | 1927 | 1791 to 2216 |  |
| lma-6 | heuristic | br | 1354 | 1239 to 1743 |  |
| lma-6 | heuristic | ge | 1865 | 1638 to 2200 |  |
| lma-6 | heuristic2 | br | 1836 | 1655 to 2154 |  |
| lma-6 | heuristic2 | ge | 1629 | 1460 to 1963 |  |
| lma-6 | heuristic2-t0 | br | 2121 | 1947 to 2410 |  |
| lma-6 | heuristic2-t0 | ge | 1791 | 1560 to 2259 |  |
| lma-6 | mcts2 (sims 8) | br | 2251 | 2121 to 2512 |  |
| lma-6 | mcts2 (sims 8) | ge | 1658 | 1485 to 1911 |  |
| lma-6 | mcts2 (sims 16) | br | 2067 | 1910 to 2333 |  |
| lma-6 | mcts2 (sims 16) | ge | 1645 | 1441 to 2045 |  |
| lma-6 | mcts2 (sims 32) | br | 2069 | 1930 to 2335 |  |
| lma-6 | mcts2 (sims 32) | ge | 1647 | 1463 to 1992 |  |
| lma-6 | pass | br | 1000 | — |  |
| lma-6 | pass | ge | 1000 | — |  |
| lma-6 | random | br | 1208 | 1088 to 1504 |  |
| lma-6 | random | ge | 1486 | 1231 to 1759 |  |
| lma-7 | greedy2 | br | 1999 | 1844 to 2218 |  |
| lma-7 | greedy2 | ge | 2269 | 2104 to 2466 |  |
| lma-7 | heuristic | br | 2293 | 1919 to 2558 |  |
| lma-7 | heuristic | ge | 2268 | 2093 to 2490 |  |
| lma-7 | heuristic2 | br | 2017 | 1859 to 2240 |  |
| lma-7 | heuristic2 | ge | 2297 | 2138 to 2511 |  |
| lma-7 | heuristic2-t0 | br | 2034 | 1867 to 2263 |  |
| lma-7 | heuristic2-t0 | ge | 2324 | 2182 to 2508 |  |
| lma-7 | mcts2 (sims 8) | br | 2033 | 1869 to 2281 |  |
| lma-7 | mcts2 (sims 8) | ge | 2322 | 2149 to 2531 |  |
| lma-7 | mcts2 (sims 16) | br | 2026 | 1883 to 2231 |  |
| lma-7 | mcts2 (sims 16) | ge | 2312 | 2164 to 2519 |  |
| lma-7 | mcts2 (sims 32) | br | 2036 | 1885 to 2300 |  |
| lma-7 | mcts2 (sims 32) | ge | 2328 | 2182 to 2531 |  |
| lma-7 | pass | br | 1000 | — |  |
| lma-7 | pass | ge | 1000 | — |  |
| lma-7 | random | br | 1753 | 1347 to 2220 |  |
| lma-7 | random | ge | 1716 | 1504 to 2002 |  |
| lma-8 | greedy2 | br | 1718 | 1554 to 1994 |  |
| lma-8 | greedy2 | ge | 2074 | 1955 to 2275 |  |
| lma-8 | heuristic | br | 1479 | 1385 to 1751 |  |
| lma-8 | heuristic | ge | 1961 | 1801 to 2141 |  |
| lma-8 | heuristic2 | br | 2382 | 2234 to 2587 |  |
| lma-8 | heuristic2 | ge | 2003 | 1781 to 2443 |  |
| lma-8 | heuristic2-t0 | br | 2173 | 2047 to 2383 |  |
| lma-8 | heuristic2-t0 | ge | 2245 | 2129 to 2434 |  |
| lma-8 | mcts2 (sims 8) | br | 2024 | 1768 to 2259 |  |
| lma-8 | mcts2 (sims 8) | ge | 2194 | 2005 to 2376 |  |
| lma-8 | mcts2 (sims 16) | br | 2020 | 1872 to 2285 |  |
| lma-8 | mcts2 (sims 16) | ge | 2185 | 2063 to 2372 |  |
| lma-8 | mcts2 (sims 32) | br | 2137 | 2021 to 2427 |  |
| lma-8 | mcts2 (sims 32) | ge | 1969 | 1768 to 2445 |  |
| lma-8 | pass | br | 1000 | — |  |
| lma-8 | pass | ge | 1000 | — |  |
| lma-8 | random | br | 1193 | 1089 to 1319 |  |
| lma-8 | random | ge | 1253 | 1023 to 1412 |  |
| lma-9 | greedy2 | br | 2214 | 2080 to 2406 |  |
| lma-9 | greedy2 | ge | 2047 | 1933 to 2216 |  |
| lma-9 | heuristic | br | 1913 | 1676 to 2186 |  |
| lma-9 | heuristic | ge | 1401 | 1312 to 1802 |  |
| lma-9 | heuristic2 | br | 1940 | 1730 to 2340 |  |
| lma-9 | heuristic2 | ge | 2330 | 2156 to 2549 |  |
| lma-9 | heuristic2-t0 | br | 2101 | 1830 to 2558 |  |
| lma-9 | heuristic2-t0 | ge | 2410 | 2198 to 2710 |  |
| lma-9 | mcts2 (sims 8) | br | 2042 | 1806 to 2403 |  |
| lma-9 | mcts2 (sims 8) | ge | 2040 | 1930 to 2216 |  |
| lma-9 | mcts2 (sims 16) | br | 2019 | 1817 to 2339 |  |
| lma-9 | mcts2 (sims 16) | ge | 1896 | 1767 to 2128 |  |
| lma-9 | mcts2 (sims 32) | br | 2024 | 1879 to 2355 |  |
| lma-9 | mcts2 (sims 32) | ge | 1902 | 1737 to 2152 |  |
| lma-9 | pass | br | 1000 | — |  |
| lma-9 | pass | ge | 1000 | — |  |
| lma-9 | random | br | 1213 | 997 to 1448 |  |
| lma-9 | random | ge | 1155 | 1057 to 1300 |  |
| sk-s19 | greedy2 | am | 2063 | 1915 to 2327 |  |
| sk-s19 | greedy2 | ge | 1451 | 1295 to 1772 |  |
| sk-s19 | heuristic | am | 1257 | 1132 to 1517 |  |
| sk-s19 | heuristic | ge | 1606 | 1440 to 1878 |  |
| sk-s19 | heuristic2 | am | 1902 | 1780 to 2092 |  |
| sk-s19 | heuristic2 | ge | 1499 | 1383 to 1749 |  |
| sk-s19 | heuristic2-t0 | am | 1949 | 1800 to 2279 |  |
| sk-s19 | heuristic2-t0 | ge | 1610 | 1458 to 1844 |  |
| sk-s19 | mcts2 (sims 8) | am | 1985 | 1823 to 2221 |  |
| sk-s19 | mcts2 (sims 8) | ge | 1506 | 1306 to 1759 |  |
| sk-s19 | mcts2 (sims 16) | am | 1944 | 1844 to 2143 |  |
| sk-s19 | mcts2 (sims 16) | ge | 1503 | 1307 to 1761 |  |
| sk-s19 | mcts2 (sims 32) | am | 1986 | 1832 to 2207 |  |
| sk-s19 | mcts2 (sims 32) | ge | 1506 | 1374 to 1759 |  |
| sk-s19 | pass | am | 1000 | — |  |
| sk-s19 | pass | ge | 1000 | — |  |
| sk-s19 | random | am | 1164 | 1055 to 1370 |  |
| sk-s19 | random | ge | 1425 | 1210 to 1658 |  |
| sk-s28 | greedy2 | ge | 1692 | 1508 to 1934 |  |
| sk-s28 | greedy2 | ru | 1842 | 1630 to 2186 |  |
| sk-s28 | heuristic | ge | 1363 | 1277 to 1583 |  |
| sk-s28 | heuristic | ru | 1472 | 1234 to 1801 |  |
| sk-s28 | heuristic2 | ge | 2106 | 1895 to 2408 |  |
| sk-s28 | heuristic2 | ru | 2166 | 2014 to 2380 |  |
| sk-s28 | heuristic2-t0 | ge | 2113 | 1937 to 2333 |  |
| sk-s28 | heuristic2-t0 | ru | 2188 | 2112 to 2371 |  |
| sk-s28 | mcts2 (sims 8) | ge | 2206 | 1996 to 2523 |  |
| sk-s28 | mcts2 (sims 8) | ru | 2220 | 2131 to 2472 |  |
| sk-s28 | mcts2 (sims 16) | ge | 2086 | 1971 to 2358 |  |
| sk-s28 | mcts2 (sims 16) | ru | 1916 | 1653 to 2380 |  |
| sk-s28 | mcts2 (sims 32) | ge | 2114 | 1956 to 2383 |  |
| sk-s28 | mcts2 (sims 32) | ru | 2191 | 2078 to 2411 |  |
| sk-s28 | pass | ge | 1000 | — |  |
| sk-s28 | pass | ru | 1000 | — |  |
| sk-s28 | random | ge | 1278 | 1182 to 1461 |  |
| sk-s28 | random | ru | 1508 | 1319 to 1790 |  |
| sk-s29 | greedy2 | am | 1802 | 1703 to 1966 |  |
| sk-s29 | greedy2 | ge | 1876 | 1662 to 2200 |  |
| sk-s29 | heuristic | am | 1299 | 1196 to 1616 |  |
| sk-s29 | heuristic | ge | 1740 | 1507 to 2120 |  |
| sk-s29 | heuristic2 | am | 2331 | 2211 to 2592 |  |
| sk-s29 | heuristic2 | ge | 1696 | 1525 to 2059 |  |
| sk-s29 | heuristic2-t0 | am | 1914 | 1770 to 2163 |  |
| sk-s29 | heuristic2-t0 | ge | 2153 | 2022 to 2410 |  |
| sk-s29 | mcts2 (sims 8) | am | 2075 | 1913 to 2310 |  |
| sk-s29 | mcts2 (sims 8) | ge | 1683 | 1520 to 2040 |  |
| sk-s29 | mcts2 (sims 16) | am | 2073 | 1807 to 2358 |  |
| sk-s29 | mcts2 (sims 16) | ge | 1681 | 1503 to 2007 |  |
| sk-s29 | mcts2 (sims 32) | am | 2180 | 2016 to 2462 |  |
| sk-s29 | mcts2 (sims 32) | ge | 1690 | 1484 to 2078 |  |
| sk-s29 | pass | am | 1000 | — |  |
| sk-s29 | pass | ge | 1000 | — |  |
| sk-s29 | random | am | 1107 | 976 to 1314 |  |
| sk-s29 | random | ge | 1141 | 886 to 1395 |  |
| sk-s31 | greedy2 | am | 2165 | 2012 to 2360 |  |
| sk-s31 | greedy2 | it | 2225 | 1924 to 2471 |  |
| sk-s31 | heuristic | am | 1671 | 1439 to 1962 |  |
| sk-s31 | heuristic | it | 1468 | 1367 to 1715 |  |
| sk-s31 | heuristic2 | am | 1974 | 1887 to 2183 |  |
| sk-s31 | heuristic2 | it | 1625 | 1554 to 1937 |  |
| sk-s31 | heuristic2-t0 | am | 1997 | 1899 to 2203 |  |
| sk-s31 | heuristic2-t0 | it | 1641 | 1553 to 1949 |  |
| sk-s31 | mcts2 (sims 8) | am | 2171 | 2037 to 2364 |  |
| sk-s31 | mcts2 (sims 8) | it | 2121 | 1964 to 2349 |  |
| sk-s31 | mcts2 (sims 16) | am | 2160 | 2076 to 2328 |  |
| sk-s31 | mcts2 (sims 16) | it | 2117 | 1982 to 2342 |  |
| sk-s31 | mcts2 (sims 32) | am | 2176 | 2089 to 2369 |  |
| sk-s31 | mcts2 (sims 32) | it | 2123 | 1959 to 2381 |  |
| sk-s31 | pass | am | 1000 | — |  |
| sk-s31 | pass | it | 1000 | — |  |
| sk-s31 | random | am | 1385 | 1119 to 1666 |  |
| sk-s31 | random | it | 1575 | 1154 to 1877 |  |
| sk-s33 | greedy2 | al | 1126 | 853 to 1490 |  |
| sk-s33 | greedy2 | ge | 1478 | 1232 to 1692 |  |
| sk-s33 | heuristic | al | 641 | 393 to 933 |  |
| sk-s33 | heuristic | ge | 1050 | 900 to 1209 |  |
| sk-s33 | heuristic2 | al | 886 | 639 to 1304 |  |
| sk-s33 | heuristic2 | ge | 1628 | 1421 to 1837 |  |
| sk-s33 | heuristic2-t0 | al | 804 | 563 to 1174 |  |
| sk-s33 | heuristic2-t0 | ge | 1301 | 1112 to 1509 |  |
| sk-s33 | mcts2 (sims 8) | al | 766 | 485 to 1122 |  |
| sk-s33 | mcts2 (sims 8) | ge | 1714 | 1546 to 1954 |  |
| sk-s33 | mcts2 (sims 16) | al | 902 | 661 to 1248 |  |
| sk-s33 | mcts2 (sims 16) | ge | 1845 | 1718 to 2061 |  |
| sk-s33 | mcts2 (sims 32) | al | 902 | 643 to 1328 |  |
| sk-s33 | mcts2 (sims 32) | ge | 1804 | 1630 to 2092 |  |
| sk-s33 | pass | al | 1000 | — |  |
| sk-s33 | pass | ge | 1000 | — |  |
| sk-s33 | random | al | 616 | 328 to 1008 |  |
| sk-s33 | random | ge | 954 | 787 to 1090 |  |
| sk-s7 | greedy2 | am | 2078 | 1881 to 2312 |  |
| sk-s7 | greedy2 | ge | 1919 | 1726 to 2279 |  |
| sk-s7 | heuristic | am | 1454 | 1257 to 1820 |  |
| sk-s7 | heuristic | ge | 1731 | 1580 to 1975 |  |
| sk-s7 | heuristic2 | am | 2580 | 2452 to 2840 |  |
| sk-s7 | heuristic2 | ge | 2139 | 1936 to 2552 |  |
| sk-s7 | heuristic2-t0 | am | 2202 | 1955 to 2432 |  |
| sk-s7 | heuristic2-t0 | ge | 1947 | 1723 to 2410 |  |
| sk-s7 | mcts2 (sims 8) | am | 1973 | 1852 to 2145 |  |
| sk-s7 | mcts2 (sims 8) | ge | 2052 | 1908 to 2372 |  |
| sk-s7 | mcts2 (sims 16) | am | 1969 | 1893 to 2156 |  |
| sk-s7 | mcts2 (sims 16) | ge | 2049 | 1912 to 2365 |  |
| sk-s7 | mcts2 (sims 32) | am | 1974 | 1848 to 2184 |  |
| sk-s7 | mcts2 (sims 32) | ge | 2054 | 1889 to 2337 |  |
| sk-s7 | pass | am | 1000 | — |  |
| sk-s7 | pass | ge | 1000 | — |  |
| sk-s7 | random | am | 1045 | 944 to 1199 |  |
| sk-s7 | random | ge | 917 | 749 to 1178 |  |
| sk-s8 | greedy2 | am | 1874 | 1653 to 2078 |  |
| sk-s8 | greedy2 | ge | 1777 | 1647 to 2025 |  |
| sk-s8 | heuristic | am | 1749 | 1584 to 1930 |  |
| sk-s8 | heuristic | ge | 1901 | 1586 to 2208 |  |
| sk-s8 | heuristic2 | am | 1973 | 1785 to 2180 |  |
| sk-s8 | heuristic2 | ge | 1944 | 1813 to 2186 |  |
| sk-s8 | heuristic2-t0 | am | 2287 | 2092 to 2510 |  |
| sk-s8 | heuristic2-t0 | ge | 1895 | 1691 to 2251 |  |
| sk-s8 | mcts2 (sims 8) | am | 2385 | 2192 to 2681 |  |
| sk-s8 | mcts2 (sims 8) | ge | 1902 | 1742 to 2196 |  |
| sk-s8 | mcts2 (sims 16) | am | 2586 | 2445 to 2870 |  |
| sk-s8 | mcts2 (sims 16) | ge | 1915 | 1814 to 2170 |  |
| sk-s8 | mcts2 (sims 32) | am | 2596 | 2395 to 2903 |  |
| sk-s8 | mcts2 (sims 32) | ge | 1994 | 1834 to 2327 |  |
| sk-s8 | pass | am | 1000 | — |  |
| sk-s8 | pass | ge | 1000 | — |  |
| sk-s8 | random | am | 1055 | 861 to 1333 |  |
| sk-s8 | random | ge | 1041 | 872 to 1269 |  |

## Role leaderboards setup

Anchor: pass; the role leaderboards and the relative table are relative to pass, which is 1000 in every group and in both leaderboards.

Role definition: the attacker of a scenario is the side returned by attackerOfScenario. The attacker of a scenario is the side of its first victory condition that names a side, else the side that moves first; the other side defends.

Pooling: the rating of a bot in a role is 1000 + (400 / ln 10) times the mean over the rated scenarios of its rating minus the rating of pass in that role, with equal weight per scenario; a bot needs at least 3 scenarios in a role, else it shows a dash and the reason.

Prior sensitivity: the Elo range column refits with the prior strength changed (ridge x0.25 and x4).

Bootstrap: 100 resamples of the games, seed 1, 95% percentile interval; the same resamples serve every interval of this report.

A zero-win pass attacker is bounded only by the prior, so attack ratings read as "better than not moving". Attack and defence are separate scales relative to the same baseline.

## Rating versus compute

Core-seconds per game are the record wall time (ms / 1000) of the games in which the bot played and the other seat is not a search bot (greedy2 or mcts2), so the cost is the bot's own; capped and undecided games count, a dash means no such game. The win rate against the default heuristic2 is pooled over scenarios and both seat assignments (decided games).

| Bot | Global Elo | Win rate vs heuristic2 (Wilson 95%) | Games vs heuristic2 | Core-seconds per game, mean | Core-seconds per game, p90 | Games with cost |
| --- | --- | --- | --- | --- | --- | --- |
| pass | 1000 | 10.7% (5.0% to 21.5%) | 56 | 2.37 | 6.23 | 252 |
| random | 1223 | 16.1% (8.7% to 27.8%) | 56 | 4.37 | 9.72 | 252 |
| heuristic | 1553 | 33.9% (22.9% to 47.0%) | 56 | 4.83 | 9.36 | 252 |
| heuristic2-t0 | 1973 | 46.4% (34.0% to 59.3%) | 56 | 6.70 | 10.85 | 252 |
| heuristic2 | 1916 | - | - | 7.88 | 12.84 | 252 |
| greedy2 | 1852 | 50.0% (37.3% to 62.7%) | 56 | 13.92 | 20.81 | 280 |
| mcts2 (sims 8) | 1970 | 53.6% (40.7% to 66.0%) | 56 | 68.96 | 175.07 | 280 |
| mcts2 (sims 16) | 1947 | 57.1% (44.1% to 69.2%) | 56 | 131.89 | 382.89 | 280 |
| mcts2 (sims 32) | 1981 | 55.4% (42.4% to 67.6%) | 56 | 265.28 | 722.11 | 280 |

The ratings of the mcts2 budgets (mcts2 (sims 8), mcts2 (sims 16), mcts2 (sims 32)) are candidate difficulty levels; fixing the levels themselves is not part of this change. Core-seconds here are the wall time of a game in one worker (CPU time only when the games ran one per core, without oversubscription).

## Head to head

| Bot A | Bot B | Games | A wins | A win rate (Wilson 95%) |
| --- | --- | --- | --- | --- |
| greedy2 | heuristic | 56 | 33 | 58.9% (45.9% to 70.8%) |
| greedy2 | heuristic2 | 56 | 28 | 50.0% (37.3% to 62.7%) |
| greedy2 | heuristic2-t0 | 56 | 23 | 41.1% (29.2% to 54.1%) |
| greedy2 | mcts2 (sims 8) | 56 | 23 | 41.1% (29.2% to 54.1%) |
| greedy2 | mcts2 (sims 16) | 56 | 25 | 44.6% (32.4% to 57.6%) |
| greedy2 | mcts2 (sims 32) | 56 | 22 | 39.3% (27.6% to 52.4%) |
| greedy2 | pass | 56 | 51 | 91.1% (80.7% to 96.1%) |
| greedy2 | random | 56 | 44 | 78.6% (66.2% to 87.3%) |
| heuristic | heuristic2 | 56 | 19 | 33.9% (22.9% to 47.0%) |
| heuristic | heuristic2-t0 | 56 | 16 | 28.6% (18.4% to 41.5%) |
| heuristic | mcts2 (sims 8) | 56 | 20 | 35.7% (24.5% to 48.8%) |
| heuristic | mcts2 (sims 16) | 56 | 19 | 33.9% (22.9% to 47.0%) |
| heuristic | mcts2 (sims 32) | 56 | 17 | 30.4% (19.9% to 43.3%) |
| heuristic | pass | 56 | 35 | 62.5% (49.4% to 74.0%) |
| heuristic | random | 56 | 34 | 60.7% (47.6% to 72.4%) |
| heuristic2 | heuristic2-t0 | 56 | 30 | 53.6% (40.7% to 66.0%) |
| heuristic2 | mcts2 (sims 8) | 56 | 26 | 46.4% (34.0% to 59.3%) |
| heuristic2 | mcts2 (sims 16) | 56 | 24 | 42.9% (30.8% to 55.9%) |
| heuristic2 | mcts2 (sims 32) | 56 | 25 | 44.6% (32.4% to 57.6%) |
| heuristic2 | pass | 56 | 50 | 89.3% (78.5% to 95.0%) |
| heuristic2 | random | 56 | 47 | 83.9% (72.2% to 91.3%) |
| heuristic2-t0 | mcts2 (sims 8) | 56 | 28 | 50.0% (37.3% to 62.7%) |
| heuristic2-t0 | mcts2 (sims 16) | 56 | 29 | 51.8% (39.0% to 64.3%) |
| heuristic2-t0 | mcts2 (sims 32) | 56 | 28 | 50.0% (37.3% to 62.7%) |
| heuristic2-t0 | pass | 56 | 52 | 92.9% (83.0% to 97.2%) |
| heuristic2-t0 | random | 56 | 45 | 80.4% (68.2% to 88.7%) |
| mcts2 (sims 8) | mcts2 (sims 16) | 56 | 28 | 50.0% (37.3% to 62.7%) |
| mcts2 (sims 8) | mcts2 (sims 32) | 56 | 27 | 48.2% (35.7% to 61.0%) |
| mcts2 (sims 8) | pass | 56 | 53 | 94.6% (85.4% to 98.2%) |
| mcts2 (sims 8) | random | 56 | 48 | 85.7% (74.3% to 92.6%) |
| mcts2 (sims 16) | mcts2 (sims 32) | 56 | 27 | 48.2% (35.7% to 61.0%) |
| mcts2 (sims 16) | pass | 56 | 53 | 94.6% (85.4% to 98.2%) |
| mcts2 (sims 16) | random | 56 | 46 | 82.1% (70.2% to 90.0%) |
| mcts2 (sims 32) | pass | 56 | 54 | 96.4% (87.9% to 99.0%) |
| mcts2 (sims 32) | random | 56 | 47 | 83.9% (72.2% to 91.3%) |
| pass | random | 56 | 25 | 44.6% (32.4% to 57.6%) |

### Per scenario and side

| Scenario | A (side) | B (side) | Games | A wins | A win rate (Wilson 95%) |
| --- | --- | --- | --- | --- | --- |
| demo-armor | greedy2 (am) | greedy2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | greedy2 (am) | heuristic (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | greedy2 (am) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | greedy2 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | greedy2 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | greedy2 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | greedy2 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | greedy2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | greedy2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | greedy2 (ge) | heuristic (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | greedy2 (ge) | heuristic2 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | greedy2 (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | greedy2 (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | greedy2 (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | greedy2 (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | greedy2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | greedy2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (ge) | heuristic2 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (ge) | heuristic2-t0 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (ge) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2 (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | heuristic2 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2 (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | heuristic2 (ge) | heuristic2-t0 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2 (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2 (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2 (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2-t0 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2-t0 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2-t0 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2-t0 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2-t0 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2-t0 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2-t0 (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | heuristic2-t0 (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2-t0 (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2-t0 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | heuristic2-t0 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 8) (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | mcts2 (sims 8) (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | mcts2 (sims 8) (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | mcts2 (sims 8) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 8) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 8) (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | mcts2 (sims 8) (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | mcts2 (sims 8) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 8) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 16) (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | mcts2 (sims 16) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | mcts2 (sims 16) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 16) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 16) (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | mcts2 (sims 16) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 16) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 32) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | mcts2 (sims 32) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 32) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 32) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | mcts2 (sims 32) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-armor | pass (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | pass (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | pass (ge) | random (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | random (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | greedy2 (am) | greedy2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (am) | heuristic (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (am) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | greedy2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | greedy2 (ge) | heuristic (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | greedy2 (ge) | heuristic2 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (ge) | heuristic2-t0 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | greedy2 (ge) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | greedy2 (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | greedy2 (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | greedy2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | greedy2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (am) | pass (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic (ge) | heuristic2 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (ge) | heuristic2-t0 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (ge) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic2 (am) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2 (am) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic2 (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2 (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2 (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic2 (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2 (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2 (ge) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic2 (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2 (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic2-t0 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic2-t0 (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | heuristic2-t0 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 8) (am) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 8) (am) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 8) (am) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 8) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 8) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 8) (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | mcts2 (sims 8) (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | mcts2 (sims 8) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 8) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 16) (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | mcts2 (sims 16) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | mcts2 (sims 16) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 16) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 16) (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | mcts2 (sims 16) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 16) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 32) (am) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 32) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 32) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 32) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 32) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | pass (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | pass (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | pass (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | random (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 (ge) | heuristic (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | greedy2 (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | greedy2 (ge) | heuristic2-t0 (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | greedy2 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | greedy2 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | greedy2 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | greedy2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | greedy2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic (ge) | heuristic2-t0 (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | heuristic (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2 (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2 (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | heuristic2 (ge) | heuristic2-t0 (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | heuristic2 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2-t0 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2-t0 (br) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | heuristic2-t0 (br) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | heuristic2-t0 (br) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | heuristic2-t0 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2-t0 (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2-t0 (ge) | mcts2 (sims 8) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | heuristic2-t0 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2-t0 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2-t0 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | heuristic2-t0 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 8) (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 8) (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 8) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 8) (br) | pass (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | mcts2 (sims 8) (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 8) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 8) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 16) (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 16) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 16) (br) | pass (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | mcts2 (sims 16) (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 16) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 16) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 32) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 32) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 32) (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-10 | mcts2 (sims 32) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | mcts2 (sims 32) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | pass (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | pass (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | pass (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-10 | random (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | greedy2 (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 (ge) | heuristic (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | greedy2 (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | greedy2 (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | greedy2 (ge) | mcts2 (sims 8) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | greedy2 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | greedy2 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | greedy2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | greedy2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic (ge) | mcts2 (sims 32) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic2 (br) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic2 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic2 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2 (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2 (ge) | heuristic2-t0 (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2 (ge) | mcts2 (sims 8) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic2 (ge) | mcts2 (sims 16) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2 (ge) | mcts2 (sims 32) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2-t0 (br) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2-t0 (br) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2-t0 (br) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2-t0 (br) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2-t0 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2-t0 (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | heuristic2-t0 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2-t0 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2-t0 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2-t0 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | heuristic2-t0 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 8) (br) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 8) (br) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 8) (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 8) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 8) (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 8) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 8) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 16) (br) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 16) (br) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 16) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 16) (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 16) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 16) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 32) (br) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 32) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 32) (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 32) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 32) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | pass (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | pass (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | pass (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | random (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 (ge) | heuristic (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | greedy2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2 (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2 (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2-t0 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2-t0 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2-t0 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2-t0 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2-t0 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2-t0 (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2-t0 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2-t0 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2-t0 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2-t0 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | heuristic2-t0 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 8) (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 8) (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 8) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 8) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 8) (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 8) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 8) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 16) (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 16) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 16) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 16) (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 16) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 16) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 32) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 32) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 32) (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 32) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | mcts2 (sims 32) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-7 | pass (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | pass (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | pass (ge) | random (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-7 | random (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | greedy2 (br) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (br) | pass (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | greedy2 (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | greedy2 (ge) | heuristic (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | greedy2 (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | greedy2 (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | greedy2 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | greedy2 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | greedy2 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | greedy2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | greedy2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic (br) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic (ge) | heuristic2 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (br) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | heuristic2 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2 (br) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | heuristic2 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (ge) | heuristic2-t0 (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2-t0 (br) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2-t0 (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2-t0 (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2-t0 (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2-t0 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2-t0 (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2-t0 (ge) | mcts2 (sims 8) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2-t0 (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2-t0 (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2-t0 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | heuristic2-t0 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 8) (br) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 8) (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 8) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 8) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 8) (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 8) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 8) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 16) (br) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 16) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 16) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 16) (br) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 16) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 16) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 32) (br) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 32) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 32) (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 32) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | mcts2 (sims 32) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | pass (br) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | pass (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | pass (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-8 | random (br) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 (br) | greedy2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | heuristic (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | heuristic2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (ge) | heuristic (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 (ge) | heuristic2 (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 (ge) | heuristic2-t0 (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 (ge) | mcts2 (sims 8) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 (ge) | mcts2 (sims 16) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 (ge) | mcts2 (sims 32) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | greedy2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (br) | heuristic (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (br) | heuristic2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (br) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-9 | heuristic (br) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (br) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic (ge) | heuristic2 (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic (ge) | heuristic2-t0 (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic (ge) | mcts2 (sims 8) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic (ge) | mcts2 (sims 16) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic (ge) | mcts2 (sims 32) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic (ge) | pass (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic (ge) | random (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic2 (br) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic2 (br) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 (br) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 (br) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 (ge) | heuristic2-t0 (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-9 | heuristic2 (ge) | mcts2 (sims 8) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic2 (ge) | mcts2 (sims 16) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic2 (ge) | mcts2 (sims 32) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic2 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (br) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (br) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (br) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (ge) | mcts2 (sims 8) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-9 | heuristic2-t0 (ge) | mcts2 (sims 16) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-9 | heuristic2-t0 (ge) | mcts2 (sims 32) (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-9 | heuristic2-t0 (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2-t0 (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) (br) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) (br) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | mcts2 (sims 8) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) (ge) | random (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 16) (br) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 16) (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 16) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 16) (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | mcts2 (sims 16) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 16) (ge) | random (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-9 | mcts2 (sims 32) (br) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 32) (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 32) (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 32) (ge) | pass (br) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 32) (ge) | random (br) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-9 | pass (br) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | pass (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | pass (ge) | random (br) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | random (br) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (am) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | greedy2 (am) | heuristic (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | greedy2 (am) | heuristic2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | greedy2 (am) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (am) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (am) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | greedy2 (ge) | heuristic (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (ge) | heuristic2 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | greedy2 (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | greedy2 (ge) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | greedy2 (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | greedy2 (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | greedy2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic (ge) | heuristic2 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic2 (am) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic2 (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic2 (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic2-t0 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic2-t0 (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | heuristic2-t0 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 8) (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 8) (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 8) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 8) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 8) (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 8) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 8) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 16) (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 16) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 16) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 16) (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 16) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 16) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 32) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 32) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 32) (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 32) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | mcts2 (sims 32) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | pass (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | pass (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | pass (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | random (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | greedy2 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | heuristic (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | heuristic2 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | heuristic2-t0 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | mcts2 (sims 8) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | mcts2 (sims 16) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | mcts2 (sims 32) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ge) | pass (ru) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | greedy2 (ge) | random (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 (ru) | heuristic (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | greedy2 (ru) | heuristic2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | greedy2 (ru) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | greedy2 (ru) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | greedy2 (ru) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | greedy2 (ru) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | greedy2 (ru) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | greedy2 (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic (ge) | heuristic (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ge) | heuristic2 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ge) | heuristic2-t0 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ge) | mcts2 (sims 8) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ge) | mcts2 (sims 16) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ge) | mcts2 (sims 32) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ge) | pass (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ge) | random (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic (ru) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | heuristic (ru) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | heuristic (ru) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | heuristic (ru) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | heuristic (ru) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | heuristic (ru) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2 (ge) | heuristic2 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2 (ge) | heuristic2-t0 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2 (ge) | mcts2 (sims 8) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2 (ge) | mcts2 (sims 16) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2 (ge) | mcts2 (sims 32) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2 (ge) | pass (ru) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2 (ge) | random (ru) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | heuristic2 (ru) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2 (ru) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2 (ru) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2 (ru) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2 (ru) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2 (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2-t0 (ge) | heuristic2-t0 (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2-t0 (ge) | mcts2 (sims 8) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2-t0 (ge) | mcts2 (sims 16) (ru) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | heuristic2-t0 (ge) | mcts2 (sims 32) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2-t0 (ge) | pass (ru) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2-t0 (ge) | random (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2-t0 (ru) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2-t0 (ru) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2-t0 (ru) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2-t0 (ru) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | heuristic2-t0 (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 8) (ge) | mcts2 (sims 8) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 8) (ge) | pass (ru) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 8) (ge) | random (ru) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | mcts2 (sims 8) (ru) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 8) (ru) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 8) (ru) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 8) (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 16) (ge) | mcts2 (sims 16) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 16) (ge) | pass (ru) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 16) (ge) | random (ru) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | mcts2 (sims 16) (ru) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 16) (ru) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 16) (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 32) (ge) | mcts2 (sims 32) (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 32) (ge) | pass (ru) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 32) (ge) | random (ru) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s28 | mcts2 (sims 32) (ru) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | mcts2 (sims 32) (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | pass (ge) | pass (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | pass (ge) | random (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | pass (ru) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s28 | random (ge) | random (ru) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | greedy2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | greedy2 (ge) | heuristic (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | greedy2 (ge) | heuristic2 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | greedy2 (ge) | heuristic2-t0 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | greedy2 (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | greedy2 (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | greedy2 (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | greedy2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | greedy2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic (ge) | heuristic2 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | heuristic (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | heuristic (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | heuristic (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (am) | heuristic2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic2 (am) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (am) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (am) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (ge) | heuristic2-t0 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | heuristic2 (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | heuristic2 (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | heuristic2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic2-t0 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic2-t0 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic2-t0 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic2-t0 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 8) (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 8) (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 8) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 8) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 8) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 8) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 8) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 16) (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 16) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 16) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 16) (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 16) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 16) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 32) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 32) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 32) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 32) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | mcts2 (sims 32) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | pass (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | pass (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | pass (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | random (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | greedy2 (am) | greedy2 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | heuristic (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | heuristic2 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | heuristic2-t0 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | mcts2 (sims 8) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | mcts2 (sims 16) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | mcts2 (sims 32) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (it) | heuristic (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s31 | greedy2 (it) | heuristic2 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | greedy2 (it) | heuristic2-t0 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | greedy2 (it) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | greedy2 (it) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | greedy2 (it) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | greedy2 (it) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | greedy2 (it) | random (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s31 | heuristic (am) | heuristic (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (am) | heuristic2 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (am) | heuristic2-t0 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (am) | mcts2 (sims 8) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (am) | mcts2 (sims 16) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (am) | mcts2 (sims 32) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic (it) | heuristic2 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic (it) | heuristic2-t0 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic (it) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic (it) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic (it) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic (it) | pass (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic (it) | random (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2 (am) | heuristic2 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 (am) | heuristic2-t0 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 (am) | mcts2 (sims 8) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 (am) | mcts2 (sims 16) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 (am) | mcts2 (sims 32) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 (it) | heuristic2-t0 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2 (it) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2 (it) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2 (it) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2 (it) | pass (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2 (it) | random (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2-t0 (am) | heuristic2-t0 (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2-t0 (am) | mcts2 (sims 8) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2-t0 (am) | mcts2 (sims 16) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2-t0 (am) | mcts2 (sims 32) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2-t0 (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2-t0 (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2-t0 (it) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2-t0 (it) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2-t0 (it) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2-t0 (it) | pass (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | heuristic2-t0 (it) | random (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | mcts2 (sims 8) (am) | mcts2 (sims 8) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 8) (am) | mcts2 (sims 16) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 8) (am) | mcts2 (sims 32) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 8) (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 8) (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 8) (it) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | mcts2 (sims 8) (it) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | mcts2 (sims 8) (it) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 8) (it) | random (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s31 | mcts2 (sims 16) (am) | mcts2 (sims 16) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 16) (am) | mcts2 (sims 32) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 16) (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 16) (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 16) (it) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | mcts2 (sims 16) (it) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 16) (it) | random (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s31 | mcts2 (sims 32) (am) | mcts2 (sims 32) (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 32) (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 32) (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 32) (it) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 32) (it) | random (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s31 | pass (am) | pass (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | pass (am) | random (it) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s31 | pass (it) | random (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | random (am) | random (it) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | greedy2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | heuristic (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | heuristic2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | greedy2 (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 (ge) | heuristic (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | greedy2 (ge) | heuristic2 (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | greedy2 (ge) | heuristic2-t0 (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | greedy2 (ge) | mcts2 (sims 8) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | greedy2 (ge) | mcts2 (sims 16) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | greedy2 (ge) | mcts2 (sims 32) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | greedy2 (ge) | pass (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | greedy2 (ge) | random (al) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic (al) | heuristic (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic (al) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic (al) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic (al) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic (al) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (al) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic (ge) | heuristic2 (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (ge) | heuristic2-t0 (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (ge) | mcts2 (sims 8) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (ge) | mcts2 (sims 16) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (ge) | mcts2 (sims 32) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (ge) | pass (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic (ge) | random (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2 (al) | heuristic2 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2 (al) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2 (al) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic2 (al) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2 (al) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic2 (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2 (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2 (ge) | heuristic2-t0 (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2 (ge) | mcts2 (sims 8) (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic2 (ge) | mcts2 (sims 16) (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic2 (ge) | mcts2 (sims 32) (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic2 (ge) | pass (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2 (ge) | random (al) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2-t0 (al) | heuristic2-t0 (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2-t0 (al) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | heuristic2-t0 (al) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2-t0 (al) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2-t0 (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2-t0 (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2-t0 (ge) | mcts2 (sims 8) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2-t0 (ge) | mcts2 (sims 16) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2-t0 (ge) | mcts2 (sims 32) (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2-t0 (ge) | pass (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | heuristic2-t0 (ge) | random (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | mcts2 (sims 8) (al) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | mcts2 (sims 8) (al) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | mcts2 (sims 8) (al) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 8) (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | mcts2 (sims 8) (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 8) (ge) | pass (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | mcts2 (sims 8) (ge) | random (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 16) (al) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 16) (al) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 16) (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | mcts2 (sims 16) (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 16) (ge) | pass (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | mcts2 (sims 16) (ge) | random (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 32) (al) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 32) (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | mcts2 (sims 32) (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | mcts2 (sims 32) (ge) | pass (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | mcts2 (sims 32) (ge) | random (al) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | pass (al) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | pass (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | pass (ge) | random (al) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | random (al) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (am) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | greedy2 (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | greedy2 (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | greedy2 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | greedy2 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | greedy2 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | greedy2 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | greedy2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (ge) | heuristic (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (ge) | heuristic2 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | greedy2 (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | greedy2 (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (am) | random (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic (ge) | heuristic2 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (am) | heuristic2 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic2 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic2 (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic2 (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic2 (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (ge) | heuristic2-t0 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2-t0 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic2-t0 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic2-t0 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic2-t0 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic2-t0 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2-t0 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2-t0 (ge) | mcts2 (sims 8) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2-t0 (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2-t0 (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2-t0 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | heuristic2-t0 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 8) (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 8) (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 8) (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 8) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 8) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 8) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 8) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 16) (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 16) (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 16) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 16) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 16) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 16) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 32) (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 32) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 32) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 32) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | mcts2 (sims 32) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | pass (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | pass (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | pass (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | random (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (am) | greedy2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (am) | heuristic (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | greedy2 (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | greedy2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | greedy2 (ge) | heuristic (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | greedy2 (ge) | heuristic2 (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | greedy2 (ge) | heuristic2-t0 (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (ge) | mcts2 (sims 8) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | greedy2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic (am) | heuristic (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic (am) | heuristic2-t0 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic (ge) | heuristic2 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic (ge) | mcts2 (sims 16) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic (ge) | mcts2 (sims 32) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2 (am) | heuristic2 (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2 (am) | mcts2 (sims 8) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2 (am) | mcts2 (sims 16) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2 (am) | mcts2 (sims 32) (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2 (ge) | heuristic2-t0 (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2 (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2 (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2 (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2-t0 (am) | heuristic2-t0 (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2-t0 (am) | mcts2 (sims 8) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2-t0 (am) | mcts2 (sims 16) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2-t0 (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2-t0 (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2-t0 (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2-t0 (ge) | mcts2 (sims 8) (am) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | heuristic2-t0 (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2-t0 (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2-t0 (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | heuristic2-t0 (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 8) (am) | mcts2 (sims 8) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 8) (am) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 8) (am) | mcts2 (sims 32) (ge) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | mcts2 (sims 8) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 8) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 8) (ge) | mcts2 (sims 16) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | mcts2 (sims 8) (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | mcts2 (sims 8) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 8) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 16) (am) | mcts2 (sims 16) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 16) (am) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 16) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 16) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 16) (ge) | mcts2 (sims 32) (am) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | mcts2 (sims 16) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 16) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 32) (am) | mcts2 (sims 32) (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 32) (am) | pass (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 32) (am) | random (ge) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 32) (ge) | pass (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 32) (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | pass (am) | pass (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | pass (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | pass (ge) | random (am) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | random (am) | random (ge) | 2 | 0 | 0.0% (0.0% to 65.8%) |

### Self-play side balance

| Scenario | Bot | First side | Games | First side wins | First side win rate (Wilson 95%) |
| --- | --- | --- | --- | --- | --- |
| demo-armor | greedy2 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | heuristic | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | heuristic2-t0 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | mcts2 (sims 8) | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | mcts2 (sims 16) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | mcts2 (sims 32) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-armor | pass | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-armor | random | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | greedy2 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | heuristic2 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | heuristic2-t0 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | mcts2 (sims 8) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | mcts2 (sims 16) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| demo-crossroads | mcts2 (sims 32) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| demo-crossroads | pass | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| demo-crossroads | random | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | greedy2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | heuristic2-t0 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 8) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 16) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | mcts2 (sims 32) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | pass | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-10 | random | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | greedy2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | heuristic2-t0 | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 8) | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-6 | mcts2 (sims 16) | br (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | mcts2 (sims 32) | br (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-6 | pass | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-6 | random | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | greedy2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | heuristic2-t0 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 8) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 16) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | mcts2 (sims 32) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | pass | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-7 | random | br (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | greedy2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | heuristic2 | br (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| lma-8 | heuristic2-t0 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 8) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 16) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | mcts2 (sims 32) | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | pass | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-8 | random | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | greedy2 | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | heuristic2 | br (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| lma-9 | heuristic2-t0 | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 8) | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 16) | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | mcts2 (sims 32) | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | pass | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| lma-9 | random | br (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s19 | greedy2 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | heuristic2 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | heuristic2-t0 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 8) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 16) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | mcts2 (sims 32) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s19 | pass | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s19 | random | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | greedy2 | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2 | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | heuristic2-t0 | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 8) | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 16) | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | mcts2 (sims 32) | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | pass | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s28 | random | ge (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | greedy2 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | heuristic2 | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s29 | heuristic2-t0 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | mcts2 (sims 8) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 16) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | mcts2 (sims 32) | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s29 | pass | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s29 | random | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s31 | greedy2 | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2 | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | heuristic2-t0 | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 8) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 16) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | mcts2 (sims 32) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | pass | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s31 | random | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | greedy2 | al (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic | al (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2 | al (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | heuristic2-t0 | al (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | mcts2 (sims 8) | al (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s33 | mcts2 (sims 16) | al (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | mcts2 (sims 32) | al (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s33 | pass | al (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s33 | random | al (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s7 | greedy2 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | heuristic2 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s7 | heuristic2-t0 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 8) | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 16) | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | mcts2 (sims 32) | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | pass | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s7 | random | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | greedy2 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2 | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | heuristic2-t0 | am (first side) | 2 | 1 | 50.0% (9.5% to 90.5%) |
| sk-s8 | mcts2 (sims 8) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 16) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | mcts2 (sims 32) | am (first side) | 2 | 2 | 100.0% (34.2% to 100.0%) |
| sk-s8 | pass | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |
| sk-s8 | random | am (first side) | 2 | 0 | 0.0% (0.0% to 65.8%) |

## Scenarios

| Scenario | Side advantage (logit) | Mean goals achieved |
| --- | --- | --- |
| demo-armor | am: -1.71, ge: +1.71 | am: 33.3% |
| demo-crossroads | am: -0.25, ge: +0.25 | am: 51.2% |
| lma-10 | br: -4.00, ge: +4.00 | br: 12.3% |
| lma-6 | br: -2.16, ge: +2.16 | br: 26.5% |
| lma-7 | br: -4.48, ge: +4.48 | br: 11.1% |
| lma-8 | br: -4.49, ge: +4.49 | br: 13.0% |
| lma-9 | br: +3.52, ge: -3.52 | ge: 17.9% |
| sk-s19 | am: -1.13, ge: +1.13 | am: 38.9% |
| sk-s28 | ge: -4.22, ru: +4.22 | ge: 13.6% |
| sk-s29 | am: -2.07, ge: +2.07 | am: 29.6% |
| sk-s31 | am: +5.12, it: -5.12 | it: 4.3% |
| sk-s33 | al: +2.06, ge: -2.06 | ge: 24.1% |
| sk-s7 | am: -3.06, ge: +3.06 | am: 22.2% |
| sk-s8 | am: -0.60, ge: +0.60 | am: 46.3% |

### Scenario flags

| Scenario | Decided games | Dominant side | Dominant side wins (Wilson 95%) | Flag | In the global rating |
| --- | --- | --- | --- | --- | --- |
| demo-armor | 162 | ge | 108/162 66.7% (59.1% to 73.5%) | - | yes |
| demo-crossroads | 162 | am | 83/162 51.2% (43.6% to 58.8%) | - | yes |
| lma-10 | 162 | ge | 142/162 87.7% (81.7% to 91.9%) | - | yes |
| lma-6 | 162 | ge | 119/162 73.5% (66.2% to 79.7%) | - | yes |
| lma-7 | 162 | ge | 144/162 88.9% (83.1% to 92.9%) | - | yes |
| lma-8 | 162 | ge | 141/162 87.0% (81.0% to 91.4%) | - | yes |
| lma-9 | 162 | br | 133/162 82.1% (75.5% to 87.2%) | - | yes |
| sk-s19 | 162 | ge | 98/162 60.5% (52.8% to 67.7%) | - | yes |
| sk-s28 | 162 | ru | 140/162 86.4% (80.3% to 90.9%) | - | yes |
| sk-s29 | 162 | ge | 114/162 70.4% (62.9% to 76.9%) | - | yes |
| sk-s31 | 162 | am | 148/162 91.4% (86.0% to 94.8%) | - | yes |
| sk-s33 | 162 | al | 123/162 75.9% (68.8% to 81.9%) | - | yes |
| sk-s7 | 162 | ge | 126/162 77.8% (70.8% to 83.5%) | - | yes |
| sk-s8 | 162 | ge | 87/162 53.7% (46.0% to 61.2%) | - | yes |

## R1 verdict

R1 verdict: INCOMPLETE for heuristic against random. PASS or FAIL judge the bot: hard side (the side that loses random vs random): heuristic win rate Wilson lower bound >= 0.75 in at least 7 of 10 scenarios (got 0); easy side: heuristic loss Wilson upper bound <= 0.1 in 10 of 10 (got 9; balanced scenarios have no easy side and count as passing). A hard side needs at least 20 decided random-vs-random games. The other states say the data cannot judge: INCOMPLETE (an R1 scenario has no heuristic-vs-random games), UNDERPOWERED (a scenario with an easy side has fewer than 35 decided easy-side games, so even 0 losses stays above the 0.1 limit), INCONCLUSIVE (fewer than 7 of 10 scenarios have a hard side that any pairing ever won in these records, so no bot could pass; got 9); they are decided in that order. This verdict is informational: M1 is complete regardless of the thresholds.

> **Why INCOMPLETE: no heuristic-vs-random games in sk-s18.**

| Scenario | Hard side | Heuristic wins (hard) | Easy side | Heuristic losses (easy, decided games) | Hard side won by any pairing (wins/decided games) | Hard ok | Easy ok |
| --- | --- | --- | --- | --- | --- | --- | --- |
| sk-s7 | both | 1/2 (lo 9.5%) | - | - | yes: 36/162 (22.2%) (weaker side) | no | n/a |
| sk-s8 | both | 2/2 (lo 34.2%) | - | - | yes: 75/162 (46.3%) (weaker side) | no | n/a |
| sk-s18 | both | 0/0 (lo 0.0%) | - | - | no: 0/0 (weaker side) | no | no |
| sk-s19 | both | 0/2 (lo 0.0%) | - | - | yes: 64/162 (39.5%) (weaker side) | no | n/a |
| sk-s29 | both | 0/2 (lo 0.0%) | - | - | yes: 48/162 (29.6%) (weaker side) | no | n/a |
| sk-s31 | both | 0/2 (lo 0.0%) | - | - | yes: 14/162 (8.6%) (weaker side) | no | n/a |
| lma-6 | both | 0/2 (lo 0.0%) | - | - | yes: 43/162 (26.5%) (weaker side) | no | n/a |
| lma-7 | both | 2/2 (lo 34.2%) | - | - | yes: 18/162 (11.1%) (weaker side) | no | n/a |
| lma-9 | both | 0/2 (lo 0.0%) | - | - | yes: 29/162 (17.9%) (weaker side) | no | n/a |
| demo-crossroads | both | 1/2 (lo 9.5%) | - | - | yes: 79/162 (48.8%) (weaker side) | no | n/a |
