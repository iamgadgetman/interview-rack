const PROFILE = "";   // optional fallback when the Resume tab is empty; the resume is the normal source of facts

const SECTIONS = [
  {id:"beh", name:"Behavioral", desc:"STAR stories: customers, coworkers, ownership, failure"},
  {id:"res", name:"Your Experience", desc:"Deep-dives on your resume, lab and GitHub"},
  {id:"bgp", name:"BGP", desc:"iBGP/eBGP, path selection, policy, multihoming"},
  {id:"rs", name:"Routing & Switching", desc:"OSPF, STP, multicast, QoS, MPLS, VLANs"},
  {id:"dc", name:"Data Center", desc:"Nexus, vPC, VXLAN/EVPN, spine-leaf"},
  {id:"jun", name:"Juniper", desc:"Junos, policy, SRX, MX/EX/QFX"},
  {id:"wifi", name:"Wireless", desc:"RF design, roaming, 802.1X, WLC vs Mist"},
  {id:"fw", name:"Firewalls & Security", desc:"Fundamentals, NAT, VPN, Palo Alto, patching"},
  {id:"lnx", name:"Linux & Automation", desc:"Proxmox, containers, Kubernetes, Ansible"},
  {id:"sre", name:"Reliability", desc:"SLOs, monitoring, change and incident process"},
  {id:"ts", name:"Troubleshooting", desc:"Scenario walk-throughs under pressure"}
];

// [id, section, difficulty 1-3, question, what a strong answer covers]
const RAW = [
["b1","beh",1,"Tell me about yourself and what led you to network engineering.","60-90 second arc through the main stages of the resume, each with one concrete result; tie it to why this role; end with a forward-looking hook."],
["b2","beh",1,"Why are you looking to leave your current role?","Positive framing with no bashing; a pull toward something (role fit, growth, location, remote flexibility) rather than only a push; shows stability and commitment; practical about logistics."],
["b3","beh",2,"Tell me about a time you dealt with a difficult customer.","STAR structure; the customer's real need versus the stated demand; empathy and active listening; clear options and timeline; outcome with the relationship preserved; what you would repeat."],
["b4","beh",2,"Tell me about a time you had to work with a difficult coworker.","A specific situation without blame; direct conversation first; focus on behavior and shared goal, not personality; judgment about when to escalate; measurable outcome; lesson learned."],
["b5","beh",2,"Describe a time you owned a ticket or project entirely on your own, start to finish.","Scoping and prioritizing; status updates without being chased; decisions made alone and why; testing and rollback plan; result with numbers; documentation or follow-up."],
["b6","beh",3,"Tell me about a time something went horribly wrong. What happened and how did you fix it?","Honest ownership; calm triage (contain, communicate, restore, then root cause); specific actions and timeline; blameless follow-up changes such as monitoring or change process; what you do differently now."],
["b7","beh",2,"How do you handle competing priorities when an outage collides with a planned project?","Triage by impact and urgency; communicate with stakeholders; delegate or defer explicitly; timeboxing; never silently drop commitments; a real example."],
["b8","beh",2,"Tell me about a time you mentored or coached someone more junior.","A specific person and skill gap; teaching approach (shadowing, runbooks, guided troubleshooting); how ownership was handed off; their growth; what you learned."],
["b9","beh",2,"Tell me about a mistake you made that affected production.","A real mistake, not a humblebrag; quantified impact; how it was detected; the fix; guardrails added afterward (peer review, pre-checks, commit confirmed)."],
["b10","beh",2,"How do you explain a complex network problem to non-technical stakeholders?","Lead with impact and ETA; analogies; avoid jargon; adjust detail by audience; written follow-up; a real example from the resume."],

["rg1","res",2,"Pick the project on your resume you are proudest of. Walk me through it from start to finish.","The problem and why it mattered; their specific role versus the team's; design choices and alternatives; how risk was managed; a measurable result; what they would do differently."],
["rg2","res",2,"Tell me about the largest network you have been responsible for. How was it built and how did you keep it consistent?","Scale in sites, devices and users; topology and standards; templates and source of truth; change control; monitoring; where it drifted and how that was fixed."],
["rg3","res",3,"Describe a migration or cutover you planned. How did you sequence it and limit the risk?","Inventory and dependency mapping; sequencing by dependency and criticality; maintenance windows; pre- and post-checks; rollback plan; communication; what went wrong and how it was handled."],
["rg4","res",2,"Tell me about a time you cleaned up or simplified something that had grown messy: firewall rules, configs or documentation.","How the mess was measured; finding unused or duplicate items safely (hit counts, logs); staged removal with rollback; stakeholder sign-off; the before and after numbers; guardrails so it stays clean."],
["rg5","res",2,"What have you automated, and how did you make sure the automation could not cause an outage?","A concrete tool or script and what it replaced; dry runs and diffs; staged rollout or canaries; idempotence; peer review; logging; read-only first."],
["rg6","res",2,"Pick something on your resume you learned outside work, such as a lab, a certification or a side project. What did it teach you that you use on the job?","A specific build or study effort; what broke and what they learned; how it changed their work; honest about depth versus production experience."],
["rg7","res",2,"Tell me about a security or compliance requirement you had to meet on the network. What did it involve?","The standard or audit; baselines and hardening (AAA, SNMPv3, logging, ACLs); segmentation; evidence for auditors; exceptions and how they were tracked."],
["rg8","res",1,"How do you keep documentation accurate over time?","Documentation as part of the change process; diagrams and a source of truth; ownership; periodic audits; automation that generates or checks docs."],

["g1","bgp",1,"Explain the difference between eBGP and iBGP, and why iBGP needs a full mesh or route reflectors.","eBGP between ASes (AS-path prepend, next-hop change, TTL); iBGP inside an AS (no AS-path change); the rule that iBGP-learned routes are not re-advertised to iBGP peers; full mesh versus route reflectors versus confederations; next-hop-self."],
["g2","bgp",2,"Walk me through the BGP best path selection process.","Weight (Cisco), highest local-pref, locally originated, shortest AS-path, lowest origin, lowest MED for the same neighbor AS, eBGP over iBGP, lowest IGP metric to next hop, then tie-breakers (oldest, router ID, cluster list). Junos differences are a plus."],
["g3","bgp",2,"A BGP neighbor is stuck in Active or Idle. How do you troubleshoot it?","Reachability to the peer address, correct neighbor IP and AS, TCP 179 blocked by ACL or firewall, update-source and multihop, MD5 or auth mismatch, router ID conflicts, max-prefix, logs and packet capture, show bgp summary and neighbor detail."],
["g4","bgp",2,"How do you influence inbound versus outbound traffic with BGP?","Outbound: local-pref and weight. Inbound: AS-path prepending, MED, provider communities, more-specific prefixes. Caveats of each and verifying with a looking glass."],
["g5","bgp",2,"What are BGP communities and how have you used them?","Tags that carry policy; standard, extended and large; well-known (no-export, no-advertise); provider communities for blackhole or local-pref; designing a community scheme; applying via route-maps or policy-statements."],
["g6","bgp",3,"You are multihomed to two ISPs. How do you design the edge so you don't become a transit AS and you're protected from route leaks?","Prefix-list and IRR filtering in and out, advertise only own prefixes, AS-path filters, max-prefix, bogon filtering, RPKI origin validation, default versus partial table, BFD, uRPF, graceful shutdown."],
["g7","bgp",3,"Explain route reflectors: how they work, how loops are prevented, and design pitfalls.","Clients and non-clients, reflection rules, originator-ID and cluster-list, redundant RRs and cluster-ID choices, RR placement and suboptimal paths or oscillation, comparison with confederations."],
["g8","bgp",2,"How can you speed up BGP convergence or make failover safer?","Hold and keepalive timers, BFD, fast external fallover, add-path and prefix-independent convergence, graceful restart, caution with route dampening, MRAI, ECMP and multipath."],

["n1","rs",1,"Explain OSPF areas and why we use them. Which LSA types matter most?","Area 0 backbone, ABRs, limiting SPF scope and summarization, stub and NSSA areas, roles of LSA types 1, 2, 3, 4, 5 and 7, DR/BDR, neighbor states, cost."],
["n2","rs",2,"OSPF neighbors are stuck in ExStart or Exchange. What do you check?","MTU mismatch first, duplicate router IDs, unicast reachability, authentication, network type and timers, ACLs; show ip ospf neighbor and interface; mtu-ignore as a workaround, not a fix."],
["n3","rs",1,"How does Spanning Tree work, and how do you prevent and troubleshoot loops?","Root election, port roles and states, RSTP and MST, root guard, BPDU guard, loop guard, portfast or edge ports, UDLD, storm control; spotting loops via MAC flapping, CPU and topology change counters."],
["n4","rs",2,"Explain how multicast works end to end: IGMP, PIM and the RP.","Receivers join via IGMP, IGMP snooping on switches, PIM sparse mode with an RP (static, BSR, anycast), RPF check, shared tree to shortest-path tree, SSM; troubleshooting with mroute and RPF failures."],
["n5","rs",2,"How do you design QoS for converged voice and data?","Classify and mark at the trust boundary (DSCP EF for voice, AF for video), queuing with a priority queue, policing and shaping, WRED, end-to-end consistency, verification with counters, LAN versus WAN differences."],
["n6","rs",2,"What is MPLS L3VPN at a high level, and when would you pick it over other WAN options?","VRFs, route distinguishers and targets, PE/CE/P roles, label stack, MP-BGP VPNv4; versus SD-WAN or IPsec over internet; trade-offs in SLA, cost and flexibility."],
["n7","rs",1,"What's the difference between trunk and access ports, and what goes wrong with native VLANs?","802.1Q tagging, native VLAN mismatch, VLAN hopping risk, allowed VLAN lists and pruning, voice VLAN; best practice of explicit trunks and an unused native VLAN."],
["n8","rs",2,"Explain how ECMP works and why per-flow hashing matters.","Equal-cost multipath, 5-tuple hashing, avoiding packet reordering, polarization, elephant flows and uneven load, resilient hashing, use in spine-leaf."],

["d1","dc",2,"Explain vPC on Nexus and its common failure modes.","Peer-link, keepalive over out-of-band VRF, peer-gateway, orphan ports, type 1 and type 2 consistency checks, split-brain behavior, role priority, auto-recovery, design best practices."],
["d2","dc",3,"Explain VXLAN with EVPN: why use it and how it works at a high level.","L2 over L3 overlay, VTEPs and VNIs, BGP EVPN control plane replacing flood-and-learn, route types 2, 3 and 5, anycast gateway, symmetric IRB, VRF multi-tenancy, underlay choices."],
["d3","dc",2,"Why do many data centers use BGP as the underlay, and what are the trade-offs?","Simplicity at scale (RFC 7938), eBGP per leaf or rack, ECMP, policy control, fast convergence with BFD, ASN planning, versus OSPF or IS-IS familiarity."],
["d4","dc",2,"Describe a spine-leaf topology and how you size oversubscription.","Every leaf to every spine, predictable east-west latency, ratio of downlink to uplink bandwidth, scaling by adding spines, failure domains, optics and cabling planning."],
["d5","dc",2,"What are the practical differences between NX-OS and IOS that trip people up?","Feature enablement (feature bgp), VRFs and mgmt0, checkpoint and rollback, ISSU, vPC, different defaults, CoPP, NX-API and Python."],
["d6","dc",2,"How do you plan a low-downtime replacement of a core switch or router?","Pre-checks and config/state capture, draining traffic (OSPF cost, BGP graceful shutdown), maintenance window, staging, rollback, validation, communication."],

["j1","jun",1,"How does the Junos commit model differ from Cisco IOS, and why does that matter operationally?","Candidate versus active config, commit check, commit confirmed, rollback 0-49, compare, atomic commits, hierarchical config, commit comments; safer remote changes."],
["j2","jun",2,"What's the difference between a Junos policy-statement and an IOS route-map?","Terms with from and then, sequential evaluation, protocol default actions, import versus export, accept/reject/next term, communities, prefix-lists versus route-filters, chaining policies."],
["j3","jun",2,"How would you troubleshoot a missing BGP route on a Juniper MX?","show bgp summary and neighbor, show route receive-protocol and advertising-protocol, show route hidden for unresolved next hops, import and export policy, show route extensive, traceoptions."],
["j4","jun",2,"Explain security zones and policies on an SRX.","Interfaces in zones, from-zone/to-zone policies, global policy, default deny, address books and applications, NAT types and order of operations, flow and session tables, show security flow session."],
["j5","jun",2,"Where would you use MX, EX, QFX and SRX in a network?","MX for routing, edge and WAN; EX for campus access; QFX for data center switching; SRX for firewalls and branch; shared Junos OS; Mist for wireless and wired assurance."],
["j6","jun",3,"How do you do a safe Junos upgrade on a redundant pair?","Release notes and compatibility, config backup and snapshot, ISSU or NSR/GRES versus rolling, upgrade the backup first, verification and rollback, chassis cluster failover considerations."],

["w1","wifi",1,"How do you plan channels and power for a dense enterprise Wi-Fi deployment?","Predictive and on-site survey, 2.4 GHz limited to 1/6/11, 5 GHz channel width trade-offs, 6 GHz, co-channel and adjacent interference, reduced transmit power, minimum data rates, AP density, RRM."],
["w2","wifi",2,"Explain how roaming works and what 802.11r, k and v do.","Client-driven roaming; 11k neighbor reports; 11v BSS transition; 11r fast transition shortening the handshake; sticky clients and thresholds; legacy client compatibility."],
["w3","wifi",2,"Compare a controller-based WLAN (Cisco WLC) with a cloud-managed one (Juniper Mist).","CAPWAP tunneling versus local breakout, control and management plane in cloud, scalability and upgrades, analytics and AI (Marvis), dependency on cloud reachability, licensing, and your hands-on view."],
["w4","wifi",2,"How does WPA2/WPA3-Enterprise with 802.1X work, and how do you troubleshoot a failing authentication?","Supplicant, authenticator, RADIUS, EAP type (PEAP or EAP-TLS), certificate trust, shared secret, logs and captures, time sync, dynamic VLAN assignment."],
["w5","wifi",3,"Users in a warehouse say Wi-Fi is slow and drops. Walk me through your investigation.","Scope and pattern, client RSSI and SNR, retries and channel utilization, interference, roaming logs, DHCP, DNS and auth, AP uplink and PoE, racking and RF obstacles, legacy scanners, survey, fix and verify."],
["w6","wifi",1,"What's the difference between 2.4, 5 and 6 GHz, and when do you use each?","Range versus capacity, channel counts, interference, legacy devices, DFS on 5 GHz, clean spectrum and WPA3 requirement on 6 GHz, power rules."],

["f1","fw",1,"Explain the difference between a stateless packet filter and a stateful firewall.","State table and session tracking, return traffic allowed automatically, TCP flags, performance, ACLs versus firewalls, limits of stateless filtering."],
["f2","fw",1,"What are the types of NAT, and where have you used each?","Static, dynamic and PAT, source versus destination NAT, port forwarding, hairpin NAT, order of operations relative to policy, troubleshooting translations."],
["f3","fw",2,"How do you design firewall zones and a DMZ?","Least privilege between zones, trust levels, default deny, DMZ for exposed services, management plane isolation, east-west segmentation, logging, change control."],
["f4","fw",2,"What makes a clean firewall rule base, and how do you stop it from drifting?","Naming and comments with ticket references, object groups, ordering, expiry dates, regular hit-count reviews, shadow rule detection, change process, audits."],
["f5","fw",2,"What does a next-gen firewall like Palo Alto add over a port-based one?","App-ID, User-ID, Content-ID, threat prevention and IPS, URL filtering, TLS inspection, policies by application, central management and logging, performance costs."],
["f6","fw",2,"Troubleshoot an IPsec site-to-site VPN that won't come up.","Phase 1 versus phase 2 parameter match, pre-shared key, peer reachability and NAT-T, UDP 500 and 4500, proxy IDs or traffic selectors, routing, logs and debugs, MTU and MSS."],
["f7","fw",1,"What's the difference between an IDS and an IPS, and where do you place them?","Passive detection versus inline prevention, false positives and tuning, placement at perimeter and segments, fail-open versus fail-closed, your Tipping Point experience."],
["f8","fw",2,"Describe your vulnerability and patch management process for network devices.","Inventory, advisories and CVE feeds, risk scoring, lab testing, maintenance windows, staged rollout, rollback, compliance reporting, handling exceptions."],

["l1","lnx",2,"Compare Proxmox and VMware for a production environment.","KVM and LXC, clustering and HA, storage options (Ceph, ZFS, vSAN), licensing and cost, ecosystem (vCenter, NSX), support, backup tooling, migration considerations."],
["l2","lnx",2,"Explain Docker networking modes and how a container reaches the outside world.","Bridge, host, macvlan and overlay; NAT via iptables masquerade; port publishing; user-defined networks and DNS; troubleshooting."],
["l3","lnx",3,"How does networking work in Kubernetes: pods, services and CNI?","Flat pod network, CNI plugins (Calico, Cilium, Flannel), Service types, kube-proxy with iptables or IPVS or eBPF, ingress, network policy, CoreDNS."],
["l4","lnx",2,"How would you use Ansible or Python to automate network changes safely?","Inventory and source of truth, Jinja templates, idempotency, check mode and diffs, staged rollouts, vaulted secrets, pre and post validation, version control, rollback; netmiko, napalm or Nornir."],
["l5","lnx",2,"Which Linux tools do you reach for when troubleshooting a network problem on a host?","ip addr and route, ss, ping, traceroute or mtr, dig, tcpdump with filters, curl -v, nft or iptables, ethtool, journalctl, conntrack."],
["l6","lnx",1,"How do iptables tables and chains work?","Tables filter, nat, mangle and raw; chains PREROUTING, INPUT, FORWARD, OUTPUT and POSTROUTING; rule order and policy; conntrack states; nftables as the successor; persistence."],

["s1","sre",2,"How do you apply SRE ideas like SLOs and error budgets to a network?","SLIs such as availability, latency and loss; SLOs per service or site; error budgets governing change velocity; user-perspective measurement with synthetic checks; burn-rate alerts."],
["s2","sre",2,"Compare SNMP polling with streaming telemetry. What do you monitor?","SNMP intervals and limits versus gNMI push and higher fidelity; interface errors and utilization, BGP state, CPU and memory, optics, latency and loss; Prometheus, Grafana, SolarWinds; flow data."],
["s3","sre",2,"Describe your change management process for network changes.","Plan, peer review, risk and impact, maintenance windows, pre and post checks, rollback plan, communication, automation, validation, an emergency path."],
["s4","sre",2,"How do you run a blameless post-incident review?","Timeline, contributing factors not people, trigger versus root cause, detection gaps, action items with owners and dates, sharing lessons, tracking follow-through."],
["s5","sre",2,"How do you approach capacity planning for WAN and data center links?","Baselines with 95th percentile utilization, growth trends, thresholds, circuit and optics lead times, burst versus sustained load, forecasting and budgeting, redundancy headroom."],
["s6","sre",2,"How do you design alerting that avoids noise but catches real outages?","Alert on symptoms and user impact, thresholds with duration, dependency suppression, severity and routing, runbooks, reviewing noisy alerts, dead-man checks."],

["t1","ts",2,"Users at a branch can't reach an internal application. What are your first ten minutes?","Scope and impact, recent changes, layered approach from L1 to L7, link and WAN and routing, DNS, firewall logs, testing from branch and data center, comparing a working site, ping, traceroute and curl, status communication."],
["t2","ts",3,"Users report intermittent packet loss to a remote site. How do you find the cause?","Pattern in time and direction, mtr from both sides, interface errors and CRCs, queue drops and policers, optic levels, ECMP path issues, provider involvement, control-plane CPU, captures, escalating with evidence."],
["t3","ts",2,"Some applications hang over a VPN while ping works fine. What's your theory?","MTU and MSS problems, PMTUD broken by blocked ICMP, fragmentation and the DF bit, MSS clamping, testing with sized pings and tcpdump, asymmetric paths, firewall state timeouts."],
["t4","ts",2,"DNS is slow or intermittently failing. How do you troubleshoot it?","dig timings from client and resolver, which resolver is used, forwarders, UDP versus TCP and truncation, caches, split-horizon, DHCP-provided servers, resolver health, query logs."],
["t5","ts",3,"It's 2 a.m. and the core network at a data center is down. What do you do in the first 15 minutes?","Declare the incident, confirm scope, communicate, out-of-band access, recent changes, power and hardware and links, rollback, bring in help, log your actions, avoid making it worse, post-incident review."],
["t6","ts",2,"You suspect a layer 2 loop is taking down a campus network. How do you confirm and contain it?","Symptoms (broadcast storm, high CPU, MAC flapping), interface counters, STP topology changes, shut the suspect port or uplink, find the source, then add BPDU guard and storm control."],
["t7","ts",2,"A BGP session to an ISP keeps flapping. What do you do?","Log notification reasons, hold-timer expiry versus interface flaps, CRCs and optics, control-plane policing, max-prefix, MTU, carrier ticket with timestamps, BFD tuning, temporary reroute."]
];

const BUILTIN = RAW.map(([id,s,d,q,k])=>({id,s,d,q,k}));

const PERSONAS = [
  {id:"dana",name:"Dana Whitfield",first:"Dana",role:"Recruiter, first-round screen",blurb:"Warm and curious. Motivation, communication, teamwork. Light technical depth.",
   style:"warm, curious and plain-spoken; follows up on motivation, communication and teamwork; keeps technical probing light",voiceIdx:0,pitch:1.1,rate:0.98,
   greet:"Hi {name}, I'm Dana from recruiting. Thanks for making time. Let's get started."},
  {id:"marcus",name:"Marcus Reyes",first:"Marcus",role:"Network engineering manager",blurb:"Direct and practical. Wants specifics, numbers, ownership and trade-offs.",
   style:"direct and practical; balances behavioral and technical; presses for specifics, numbers, ownership and trade-offs",voiceIdx:1,pitch:0.9,rate:1.0,
   greet:"Hi {name}, I'm Marcus, the network engineering manager. I have a few questions for you. Let's dive in."},
  {id:"priya",name:"Priya Raman",first:"Priya",role:"Principal network architect",blurb:"Terse and rigorous. Protocol detail, failure modes, design reasoning.",
   style:"terse and rigorous; pushes on protocol details, failure modes and design trade-offs; answers vague claims with a sharper question",voiceIdx:2,pitch:1.0,rate:1.06,
   greet:"{name}, I'm Priya. I lead architecture. I'll be going deep, so be precise. First question."},
  {id:"sam",name:"Sam Okafor",first:"Sam",role:"SRE and operations lead",blurb:"Calm incident commander. Detection, blast radius, rollback, communication.",
   style:"calm incident-commander; cares about detection, blast radius, rollback, communication and learning afterward",voiceIdx:3,pitch:0.96,rate:1.02,
   greet:"Hey {name}, Sam here, I run operations. Let's talk about how you keep things running."}
];

const DEFAULTS = {
  persona:"marcus", sections:SECTIONS.map(s=>s.id), count:10, order:"random", diff:0, starredFirst:false,
  perQ:120, total:0, autoSubmit:true, followups:1,
  speak:true, voiceURI:"auto", rate:1, volume:1, autoListen:true, ttsEngine:"auto", ttsVoice:"auto", sttEngine:"auto",
  useScenario:true, job:"", name:"", prefs:""
};
