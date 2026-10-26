FROM python:3.12-slim
WORKDIR /srv
RUN pip install --no-cache-dir aiohttp==3.14.5 PyJWT cryptography
COPY app/signal_server.py app/signal_server.py
COPY hub/hub.py hub/hub.py
COPY hub/admin.py hub/admin.py
VOLUME /data
EXPOSE 8080
CMD ["python", "hub/hub.py", "--host", "0.0.0.0"]
