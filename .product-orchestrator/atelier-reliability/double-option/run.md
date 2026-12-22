# Double Option · r4
D1 packaged identity and gesture tests. D2 and D3 two five-cycle foreground runs with real helper lifecycle and simulated keyboard events. D4 staged capture and restart. D5 physical cross-app use with Accessibility and Input Monitoring remains unverified.
Earlier runs encountered a short-lived PID race, loss of focus and Escape handling failure. The focused panel now keeps the host as key window, the host handles Escape, and tests check visibility and termination before the next activation. Desktop and native detection both use two Option releases within 550 ms.
