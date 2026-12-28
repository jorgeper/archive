# Workout Book

A vanilla JS workout tracking app. No frameworks, no dependencies — just HTML, CSS, and JavaScript with localStorage for data persistence.

## Build and run locally

```bash
cd workout-app
docker build -t workout-app .
docker run -d -p 3001:80 --name workout-app workout-app
```

Open http://localhost:3001 in your browser (or on your iPhone on the same network, use your Mac's local IP).

### Redeploy locally after changes

```bash
docker rm -f workout-app && docker build -t workout-app . && docker run -d -p 3001:80 --name workout-app workout-app
```

### Without Docker

```bash
cd workout-app
python -m http.server 8000
```

## iPhone usage

Open the URL in Safari and tap **Share > Add to Home Screen**. The app runs full-screen and stores all data in your browser's localStorage.
