FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY *.ts soak.test.js schema.sql ./
COPY web ./web
COPY data ./data
USER node
CMD ["node","api.ts"]
