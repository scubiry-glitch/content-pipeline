# Content Pipeline API Dockerfile
FROM node:18-alpine

# Install dependencies
RUN apk add --no-cache \
    curl \
    postgresql-client \
    chromium \
    poppler-utils \
    font-noto-cjk
ENV RESEARCH_CHROME_BIN=/usr/bin/chromium

# Set working directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies
RUN npm ci --only=production && npm cache clean --force

# Copy application files
COPY dist ./dist
# meeting-notes：initDatabase 在运行时读取 001–009 SQL（dist 不含 src）
COPY src/modules/meeting-notes/migrations ./meeting-notes-migrations
COPY src/modules/content-library/migrations ./content-library-migrations
COPY src/db/migrations/050-kernel-registry.sql ./kernel-migrations/
COPY src/db/migrations/052-workspace-research.sql ./kernel-migrations/
COPY src/db/migrations/054-kernel-migrations.sql ./kernel-migrations/
COPY src/modules/ceo/migrations ./ceo-migrations
COPY src/db/migrations/048-ceo-l4-incremental.sql src/db/migrations/049-confidentiality-and-egress-audit.sql ./ceo-migrations/

# Create directories for uploads and logs
RUN mkdir -p uploads logs

# Expose port
EXPOSE 3000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:3000/health || exit 1

# Start the application
CMD ["node", "dist/index.js"]
