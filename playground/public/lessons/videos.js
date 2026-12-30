// Videos per lesson id. Every ID was checked with YouTube's oEmbed endpoint (exists, public,
// embeddable) and titles/channels are the ones YouTube returned. Checked 2026-12-12.
// Shape: { "<lesson-id>": [{ id, title, channel, kind: "explainer" | "lecture", why }] }
export default {
  scalability: [
    { id: "dvRFHG2-uYs", title: "Vertical Vs Horizontal Scaling: Key Differences You Should Know", channel: "ByteByteGo", kind: "explainer", why: "A clear visual comparison of scaling up versus scaling out, with the trade-offs of each." },
    { id: "xpDnVSmNFX0", title: "System Design BASICS: Horizontal vs. Vertical Scaling", channel: "Gaurav Sen", kind: "explainer", why: "A whiteboard intro to why systems scale out and what that costs in consistency and network calls." },
    { id: "4NR2tQ3rOSg", title: "The Queueing Formula Everyone Should Know", channel: "AppliedMathNotes", kind: "explainer", why: "Builds intuition for how queueing ties together throughput, latency and utilisation." },
  ],
  availability: [
    { id: "LdvduBxZRLs", title: "Design Patterns for High Availability: What gets you 99.999% uptime?", channel: "Gaurav Sen", kind: "explainer", why: "Shows how redundancy and failover patterns translate into availability nines." },
    { id: "tEylFyxbDLE", title: "SLIs, SLOs, SLAs, oh my! (class SRE implements DevOps)", channel: "Google Cloud Tech", kind: "explainer", why: "Google SRE's short explanation of how SLIs, SLOs and SLAs relate to availability targets." },
  ],
  cap: [
    { id: "BHqjEjzAicA", title: "CAP Theorem Simplified", channel: "ByteByteGo", kind: "explainer", why: "A short, visual statement of CAP and what the partition trade-off really means." },
    { id: "uNxl3BFcKSA", title: "Distributed Systems 5.2: Quorums", channel: "Martin Kleppmann", kind: "lecture", why: "A rigorous Cambridge lecture on quorum reads and writes and why W+R>N gives read-after-write consistency." },
    { id: "k-Yaq8AHlFA", title: "L16: The CAP Theorem", channel: "Distributed Systems Course", kind: "lecture", why: "A university-style lecture on CAP and the consistency models behind it." },
  ],
  estimation: [
    { id: "FqR5vESuKe0", title: "Latency Numbers Programmer Should Know: Crash Course System Design #1", channel: "ByteByteGo", kind: "explainer", why: "Walks through the key latency numbers (cache, memory, disk, network) and what they imply for design." },
    { id: "MFTt0zo_QIA", title: "Back of the Envelope Estimation, A Framework for System Design Interview", channel: "Hüseyin BABAL", kind: "explainer", why: "A step-by-step framework for estimating QPS, storage and bandwidth in an interview." },
    { id: "modXC5IWTJI", title: "Building Software Systems At Google and Lessons Learned", channel: "Stanford", kind: "lecture", why: "Jeff Dean's Stanford talk, the source of the 'numbers everyone should know' and back-of-the-envelope design." },
  ],
  "dns-cdn": [
    { id: "27r4Bzuj5NQ", title: "Everything You Need to Know About DNS: Crash Course System Design #4", channel: "ByteByteGo", kind: "explainer", why: "Covers DNS resolution end to end: resolvers, root, TLD and authoritative servers, and caching/TTL." },
    { id: "uOfonONtIuk", title: "How DNS Works - Computerphile", channel: "Computerphile", kind: "explainer", why: "Dr Mike Pound explains how names turn into IP addresses through the DNS hierarchy." },
    { id: "RI9np1LWzqw", title: "What Is A CDN? How Does It Work?", channel: "ByteByteGo", kind: "explainer", why: "Explains edge caching, routing users to nearby PoPs, and the performance and security benefits of a CDN." },
    { id: "Bsq5cKkS33I", title: "What is a Content Delivery Network (CDN)?", channel: "IBM Technology", kind: "explainer", why: "A concise whiteboard explanation of CDN architecture and why it lowers latency." },
  ],
  "load-balancing": [
    { id: "K0Ta65OqQkY", title: "What is LOAD BALANCING? ⚖️", channel: "Gaurav Sen", kind: "explainer", why: "An intuitive intro to why load balancers exist and how requests get spread across servers." },
    { id: "dBmxNsS3BGE", title: "Top 6 Load Balancing Algorithms Every Developer Should Know", channel: "ByteByteGo", kind: "explainer", why: "Compares round robin, least connections, weighted, IP hash and other algorithms." },
    { id: "aKMLgFVxZYk", title: "Load balancing in Layer 4 vs Layer 7 with HAPROXY Examples", channel: "Hussein Nasser", kind: "lecture", why: "A detailed look at L4 vs L7 load balancing, with the pros, cons and HAProxy examples." },
  ],
  caching: [
    { id: "dGAgxozNWFE", title: "Cache Systems Every Developer Should Know", channel: "ByteByteGo", kind: "explainer", why: "A tour of the caching layers from client to database, plus common caching strategies." },
    { id: "wh98s0XhMmQ", title: "Caching Pitfalls Every Developer Should Know", channel: "ByteByteGo", kind: "explainer", why: "Covers cache stampede, penetration and avalanche, and how to mitigate each." },
    { id: "G1rOthIU-uo", title: "Redis in 100 Seconds", channel: "Fireship", kind: "explainer", why: "A fast intro to Redis as an in-memory key-value cache." },
    { id: "U3RkDLtS7uY", title: "What are Distributed CACHES and how do they manage DATA CONSISTENCY?", channel: "Gaurav Sen", kind: "lecture", why: "Goes deeper on write-through vs write-back, eviction (LRU) and consistency in distributed caches." },
  ],
  databases: [
    { id: "5faMjKuB9bc", title: "What is DATABASE SHARDING?", channel: "Gaurav Sen", kind: "explainer", why: "Explains horizontal partitioning, choosing a shard key, and the pitfalls of sharding." },
    { id: "UF9Iqmg94tk", title: "Consistent Hashing | Algorithms You Should Know #1", channel: "ByteByteGo", kind: "explainer", why: "Shows how the hash ring and virtual nodes keep data movement small when nodes change." },
    { id: "W2Z7fbCLSTw", title: "7 Database Paradigms", channel: "Fireship", kind: "explainer", why: "A quick survey of relational and NoSQL database types and when to use each." },
    { id: "mBUCF1WGI_I", title: "Distributed Systems 5.1: Replication", channel: "Martin Kleppmann", kind: "lecture", why: "A rigorous lecture on replication, retries, idempotence and the consistency issues it creates." },
  ],
  async: [
    { id: "oUJbuFMyBDk", title: "What is a MESSAGE QUEUE and Where is it used?", channel: "Gaurav Sen", kind: "explainer", why: "Motivates message queues for async processing, load distribution and fault tolerance." },
    { id: "xeBY8fCWfvU", title: "Handling Duplicate Messages (Idempotent Consumers)", channel: "CodeOpinion", kind: "explainer", why: "Explains why at-least-once delivery causes duplicates and how idempotent consumers give effectively-once processing." },
    { id: "0KYoIvrM9VY", title: "Backpressure Explained", channel: "Petabridge", kind: "explainer", why: "Explains backpressure between fast producers and slow consumers in async systems." },
  ],
  reliability: [
    { id: "FU4WlwfS3G0", title: "System Design Interview - Rate Limiting (local and distributed)", channel: "System Design Interview", kind: "lecture", why: "An in-depth walkthrough of the token bucket algorithm and building local and distributed rate limiters." },
    { id: "ADHcBxEXvFA", title: "Circuit Breaker Pattern - Fault Tolerant Microservices", channel: "Defog Tech", kind: "explainer", why: "Explains the closed, open and half-open circuit breaker states and how they stop cascading failures." },
    { id: "WjEmM1Jy79M", title: "Retry Storms Explained: How Exponential Backoff with Jitter Prevents System Meltdowns", channel: "SystemDR - Scalable System Design", kind: "explainer", why: "Shows why naive retries amplify outages and how exponential backoff with jitter fixes it." },
  ],
  patterns: [
    { id: "lTAcCNbJ7KE", title: "What Are Microservices Really All About? (And When Not To Use It)", channel: "ByteByteGo", kind: "explainer", why: "Compares microservices with a monolith, including when microservices are not worth it." },
    { id: "6ULyxuHKxg8", title: "What is API Gateway?", channel: "ByteByteGo", kind: "explainer", why: "Explains what an API gateway does: routing, auth, rate limiting and aggregation." },
    { id: "R2FT5edyKOg", title: "Bulkhead Pattern - Fault Tolerant Microservices", channel: "Defog Tech", kind: "explainer", why: "Shows how isolating resource pools keeps one slow dependency from taking down a whole service." },
    { id: "CZ3wIuvmHeM", title: "Mastering Chaos - A Netflix Guide to Microservices", channel: "InfoQ", kind: "lecture", why: "A classic Netflix talk on running microservices at scale with circuit breakers, bulkheads and fallbacks." },
  ],
  "url-shortener": [
    { id: "iUU4O1sWtJA", title: "Beginner System Design Interview: Design Bitly w/ a Ex-Meta Staff Engineer", channel: "Hello Interview", kind: "lecture", why: "A full interview-style walkthrough of designing Bitly, from requirements to scaling." },
    { id: "qSJAvd5Mgio", title: "Design a URL Shortener (Bitly) - System Design Interview", channel: "NeetCodeIO", kind: "lecture", why: "Another complete walkthrough covering short-code generation, storage and redirect caching." },
    { id: "JQDHz72OA3c", title: "URL shortener system design | tinyurl system design | bitly system design", channel: "Tech Dummies - Narendra Lakshmana Gowda", kind: "lecture", why: "A detailed whiteboard design covering base62 encoding, key generation and database choices." },
  ],
  "live-infra": [
    { id: "JKxlsvZXG7c", title: "NGINX Explained in 100 Seconds", channel: "Fireship", kind: "explainer", why: "A quick overview of Nginx as a web server, reverse proxy and load balancer." },
    { id: "hcw-NjOh8r0", title: "NginX Crash Course", channel: "Hussein Nasser", kind: "lecture", why: "A hands-on deep dive on configuring Nginx as an L4/L7 reverse proxy and load balancer." },
    { id: "Gjnup-PuquQ", title: "Docker in 100 Seconds", channel: "Fireship", kind: "explainer", why: "A fast intro to containers, images and Dockerfiles." },
    { id: "SXwC9fSwct8", title: "Ultimate Docker Compose Tutorial", channel: "TechWorld with Nana", kind: "lecture", why: "A thorough tutorial on defining and running multi-container setups with Docker Compose." },
  ],
};
