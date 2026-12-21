FROM debian:trixie-slim AS engine
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && curl -fsSL https://github.com/OpenRCT2/OpenRCT2/releases/download/v0.4.11/OpenRCT2-0.4.11-linux-x86_64.AppImage -o /tmp/engine \
    && echo '505780691022cd120df1db183368aa2d369e7d3abb7e005ea13e2db89398dd12  /tmp/engine' | sha256sum -c - \
    && chmod +x /tmp/engine && cd /tmp && ./engine --appimage-extract >/dev/null
FROM debian:trixie-slim
RUN sed -i 's/Components: main$/Components: main contrib non-free/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends openrct2 tigervnc-standalone-server xdotool x11-xserver-utils \
       python3 x11-utils fonts-dejavu-core libgpg-error0 \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --uid 10001 player && mkdir /profile && chown player /profile
COPY seat.py /opt/seat.py
COPY checkpoint.js parkfile.py /opt/
COPY --from=engine /tmp/squashfs-root /opt/openrct2
USER player
ENV HOME=/home/player DISPLAY=:9 SDL_AUDIODRIVER=dummy SDL_VIDEODRIVER=x11
CMD ["python3", "-u", "/opt/seat.py"]

