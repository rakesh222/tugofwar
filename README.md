# Math Tug of War

A two-player online game. Each player uses their own device. Both see the same sum (+, −, ×, ÷);
whoever answers correctly first makes their team pull the rope. Pull the flag 5 steps to your side to win.
A wrong answer freezes you for 1.5 seconds.

## Play
1. Open the site. A game room is created for you (the link ends in `?room=XXXXX`).
2. Pick **Play LEFT** (Blue) or **Play RIGHT** (Red).
3. Click **Copy invite link** and send it to your opponent. They pick the other side.
4. 3-2-1 — solve fast!

## Run locally
```
node server.js
```
Open http://localhost:3000. No `npm install` needed (no dependencies).

## Deploy on Render (free)
This repo contains `render.yaml`. In Render: **New → Blueprint**, pick this GitHub repo, **Apply**.
Note: free Render services sleep after ~15 minutes without visitors; the first visit after that takes ~1 minute to wake up.
