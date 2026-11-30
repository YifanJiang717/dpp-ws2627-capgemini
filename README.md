# DPP AI Data and Compliance Layer

**TUM × Capgemini · Winter Semester 2026/27**

This project aims to extend an existing Fashion Digital Product Passport (DPP) platform
with a reusable AI-assisted data and compliance layer. The existing CAP backend
and React frontend provide the starting point for the team's new work.


## Project origin and scope

The inherited platform was developed by the previous TUM × Capgemini project team.
Its source is https://github.com/RaphiGai/Digital-Product-Passport.
The starting commit for this repository is
[`ab7cbf4`](https://github.com/RaphiGai/Digital-Product-Passport/commit/ab7cbf46fea0738142a7f5ed5f5d0c8285bdad9d).
The original Git history is retained to make the origin of the implementation traceable.


## Repository structure

| Folder | Content |
|---|---|
| [`dpp_backend/`](dpp_backend/) | SAP CAP backend (Node.js, CDS, OData V4) — data model, business logic, authentication, QR/passport services. Deployed as its own MTA. |
| [`dpp_frontend/`](dpp_frontend/) | DPP Studio — React SPA (Vite, Tailwind, TanStack Query) plus standalone approuter. Deployed as its own MTA. |

Both halves are independent deployables with their own `mta.yaml`; see the README in each folder for setup, development and deployment instructions.

## Original project demo

The previous project team provided the following hosted demo on SAP BTP:

- **DPP Studio (company app):** https://cf-procode-bas-dev-dpp-frontend-approuter.cfapps.eu10-004.hana.ondemand.com
- **Demo login:** username `alice.advanced`, password `DPP` (demo tenant, `company_advanced` role)

The public consumer view requires no login — open any published passport via its QR code or share link from within the studio.

## Quick start

```bash
# Backend (http://localhost:4004)
cd dpp_backend
npm install
npm run watch

# Frontend dev server (http://localhost:5173)
cd dpp_frontend/app
npm install
npm run dev
```

## CI

GitHub Actions runs separate workflows per folder (path-filtered): backend lint/build/test and frontend lint/build.
