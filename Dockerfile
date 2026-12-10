# Night Watch - optional container image.
#
# The service does NOT need Docker to run. The primary deployment is Render's
# native Node.js runtime (see render.yaml), which reads the start command
# from package.json.
#
# This Dockerfile is here for the alternative: a local container, or any
# platform that wants a container image instead of a build command.
#
#   docker build -t night-watch .
#   docker run -p 3000:3000 night-watch
#
# The service keeps its state in memory, so it runs as a single Node.js
# process. There is no clustering and no horizontal scaling: two processes
# would each hold half the sessions and neither would know about the other's.

FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# The dependencies are installed first so that a change to the source does
# not invalidate the layer that holds them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Only the source is needed to run the service. The tests, the fixture and
# the scripts live outside the image.
COPY src ./src

# The service listens here. The port is also read from the environment at
# run time, so a platform that assigns one can set PORT.
ENV PORT=3000
ENV HOST=0.0.0.0

EXPOSE 3000

# The health endpoint answers as soon as the app is up.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

USER node

CMD ["node", "src/server.js"]
