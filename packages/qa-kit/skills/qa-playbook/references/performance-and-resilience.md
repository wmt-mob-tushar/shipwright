# Performance and resilience
- **What users feel (web):** LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1. Lab tools cannot measure real INP. **Mobile:** launch time, scroll jank, memory growth, ANRs, battery.
- Measure before claiming: report the number, device, network and build. Do not call something slow without an observed value. Test with realistic data volume; an empty database hides slow queries.
- Load tests run only on an agreed non-production environment with realistic traffic, and watch server metrics as well as client response times.
- **Resilience:** state the expected behaviour first ("if the API is down, the app shows cached data and an error"), then cause the smallest safe failure: slow network, lost connection, 500s, timeouts, an unavailable dependency, full disk, wrong device clock. Check the message, recovery and that no data is lost.
- **Production:** only read-only or clearly synthetic checks, never real charges or notifications to real users. Assert the user's goal (login works, results appear), not just a 200 status. Know the rollback before the change. Production errors and logs are a ready-made list of tests worth writing.
