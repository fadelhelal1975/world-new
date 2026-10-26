# Build from the persistlink folder:  docker build -f hub/Dockerfile -t persistlink-hub .
FROM python:3.12-slim
WORKDIR /srv
RUN pip install --no-cache-dir aiohttp==3.14.5
COPY app/signal_server.py app/signal_server.py
COPY hub/hub.py hub/hub.py
ENV PL_HUB_DB=/data/hub.db PL_TRUST_PROXY=1 PORT=8080
VOLUME /data
EXPOSE 8080
CMD ["python", "hub/hub.py", "--host", "0.0.0.0"]
