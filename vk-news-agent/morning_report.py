"""Утренняя сводка для Ярославля: прогноз и недавние дорожные сообщения."""
from __future__ import annotations

import argparse
import json
import logging
import math
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from agent import AGENT_DIR, append_github_summary, load_config
from dedup_store import DedupStore, make_post_guid
from news_fetcher import decode_http_bytes, fetch_url_bytes, parse_feed_xml
from vk_publisher import VKAPIError, VKPublisher, resolve_configured_vk_group

MSK = timezone(timedelta(hours=3))
WEATHER_URL = (
    'https://api.open-meteo.com/v1/forecast?latitude=57.6261&longitude=39.8845'
    '&daily=temperature_2m_min,temperature_2m_max,precipitation_probability_max,weather_code'
    '&timezone=Europe%2FMoscow&forecast_days=1'
)
ROAD_FEED = 'https://76.ru/rss-feeds/rss.xml'
MAP_URL = 'https://yandex.ru/maps/16/yaroslavl/'
ROAD_WORDS = re.compile(r'пробк|затор|перекры|ограничен.*движен|закро[юе]|дтп|ремонт.*дорог|дорожн.*ремонт', re.I)
CITY = re.compile(r'\b(?:в|по)\s+ярославле\b', re.I)


def weather_description(code: int) -> str:
    if code == 0:
        return 'ясно'
    if code in (1, 2, 3):
        return 'облачность'
    if code in (45, 48):
        return 'туман'
    if code in (51, 53, 55, 56, 57):
        return 'морось'
    if code in (61, 63, 65, 66, 67, 80, 81, 82):
        return 'дождь'
    if code in (71, 73, 75, 77, 85, 86):
        return 'снег'
    if code in (95, 96, 99):
        return 'гроза'
    return ''


def fetch_weather(now: datetime) -> str:
    """Возвращает данные только на сегодняшнюю дату в МСК; осадки — максимум за сутки."""
    try:
        raw, _, _ = fetch_url_bytes(WEATHER_URL, timeout=12)
        data = json.loads(raw.decode('utf-8'))
        daily = data['daily']
        if data.get('timezone') != 'Europe/Moscow' or daily['time'][0] != now.astimezone(MSK).date().isoformat():
            raise ValueError('Прогноз на другую дату или часовой пояс')
        low = float(daily['temperature_2m_min'][0])
        high = float(daily['temperature_2m_max'][0])
        if not all(map(math.isfinite, (low, high))) or not -70 <= low <= high <= 60:
            raise ValueError('Нет корректной температуры')
        result = f'Прогноз на сутки: от {low:+.0f} до {high:+.0f} °C.'
        code = daily.get('weather_code', [None])[0]
        desc = weather_description(code)
        if desc:
            result += f' Ожидается: {desc}.'
        prob = daily.get('precipitation_probability_max', [None])[0]
        if isinstance(prob, (int, float)) and not isinstance(prob, bool) and math.isfinite(prob) and 0 <= prob <= 100:
            result += f' Максимальная вероятность осадков за сутки: {prob:.0f}%.'
        return result + '\nИсточник: Open-Meteo — https://open-meteo.com/'
    except (OSError, ValueError, TypeError, KeyError, IndexError, OverflowError) as exc:
        logging.warning('Прогноз погоды недоступен: %s', exc)
        return 'Прогноз погоды получить не удалось.'


def fetch_road_reports(now: datetime) -> list[tuple[str, str, datetime]]:
    """Недавние сообщения СМИ, а не сведения о пробках в реальном времени."""
    try:
        raw, content_type, _ = fetch_url_bytes(ROAD_FEED, timeout=12)
        items = parse_feed_xml(decode_http_bytes(raw, content_type),
                               {'name': '76.ru', 'url': ROAD_FEED, 'category': 'local_76'})
    except (OSError, ValueError) as exc:
        logging.warning('Дорожная лента недоступна: %s', exc)
        return []
    reports = []
    for item in items:
        published = item.published_at
        if not published or published.tzinfo is None or not timedelta(0) <= now - published <= timedelta(hours=24):
            continue
        title = ' '.join(item.title.split())
        url = urlsplit(item.url)
        host = (url.hostname or '').lower()
        if (not CITY.search(title) or not ROAD_WORDS.search(title) or len(title) > 250 or
                url.scheme != 'https' or (host != '76.ru' and not host.endswith('.76.ru'))):
            continue
        reports.append((title, item.url, published))
    return sorted(reports, key=lambda report: report[2], reverse=True)[:2]


def render_report(now: datetime, weather: str, reports: list[tuple[str, str, datetime]]) -> str:
    parts = [f"🚗 Ярославль: дороги и погода — {now.astimezone(MSK):%d.%m.%Y}",
             f'🌤 Погода\n{weather}']
    if reports:
        lines = ['🛣 Дорожные сообщения за последние 24 часа (ситуация могла измениться):']
        for title, url, published in reports:
            lines.append(f"• {title} — 76.ru, {published.astimezone(MSK):%d.%m %H:%M} МСК\n{url}")
        parts.append('\n'.join(lines))
    else:
        parts.append('🛣 Дороги: свежих сообщений по городу в ленте 76.ru не найдено или лента недоступна. Это не означает, что заторов и ограничений нет.')
    parts.append(f'Актуальную обстановку и пробки проверяйте на карте: {MAP_URL}')
    return '\n\n'.join(parts)


def run(state_path: Path, config_path: Path, *, dry_run: bool = False) -> int:
    now = datetime.now(timezone.utc)
    day = now.astimezone(MSK).date().isoformat()
    key = f'morning-report://yaroslavl/{day}'
    store = DedupStore(state_path=state_path)
    if any(item.get('url') == key for item in store.items):
        print('Сводка за этот день уже опубликована.')
        return 0
    text = render_report(now, fetch_weather(now), fetch_road_reports(now))
    print(text)
    if dry_run:
        append_github_summary(f'## Предпросмотр утренней сводки\n\n{text}')
        return 0
    token = os.getenv('VK_TOKEN', '').strip()
    if not token:
        raise ValueError('Не задан VK_TOKEN')
    group, group_id = resolve_configured_vk_group(load_config(config_path))
    publisher = VKPublisher(vk_token=token, vk_group=group,
                            vk_user_token=os.getenv('VK_USER_TOKEN', '').strip(), fallback_group_id=group_id)
    result = publisher.publish_post(text, guid=make_post_guid(key), require_photo=False)
    if not result.get('post_id'):
        raise ValueError('ВК не вернул идентификатор записи')
    store.record_published(url=key, title=f'Дороги и погода в Ярославле {day}',
                           guid=make_post_guid(key), category='morning',
                           vk_post_id=result['post_id'], photo_attached=False)
    store.save()
    append_github_summary(f"## Утренняя сводка опубликована\n\n{result['post_url']}\n\n{text}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--state', type=Path, default=AGENT_DIR / 'state' / 'published.json')
    parser.add_argument('--config', type=Path, default=AGENT_DIR / 'config.json')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    try:
        return run(args.state, args.config, dry_run=args.dry_run)
    except (OSError, ValueError, VKAPIError) as exc:
        logging.error('Утренняя сводка не опубликована: %s', exc)
        append_github_summary(f'## Утренняя сводка не опубликована\n\n{exc}')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
