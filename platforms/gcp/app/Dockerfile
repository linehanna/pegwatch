# PegWatch web app + Decision API in one container (Cloud Run).
# Build context = REPO ROOT (see cloudbuild.yaml).

# 1. React app → static files
FROM node:22-alpine AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# 2. .NET API
FROM mcr.microsoft.com/dotnet/sdk:10.0-alpine AS api
WORKDIR /src
COPY api/PegWatch.Api/PegWatch.Api.csproj api/PegWatch.Api/
RUN dotnet restore api/PegWatch.Api/PegWatch.Api.csproj
COPY api/PegWatch.Api/ api/PegWatch.Api/
RUN dotnet publish api/PegWatch.Api/PegWatch.Api.csproj -c Release -o /app --no-restore

# 3. Runtime: small alpine image, non-root user, the React build served from wwwroot
FROM mcr.microsoft.com/dotnet/aspnet:10.0-alpine
WORKDIR /app
COPY --from=api /app ./
COPY --from=web /src/web/dist ./wwwroot
ENV ASPNETCORE_URLS=http://+:8080 \
    ASPNETCORE_ENVIRONMENT=Production
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "PegWatch.Api.dll"]
