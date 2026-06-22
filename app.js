/**
 * Taiwan-Okinawa Oral History Support Platform - Core Logic
 */

// グローバル変数
let map;
let baseLayers = {};
let activeHistoricalLayer = null;
let mapMarkers = [];
let routeLine = null;
let currentSpeakerData = null;

// 歴史地名・エンティティ（JSONとknowledgeBaseのマージ結果）
let mergedEntities = [];
let warningShown = false;

// GPSとフィールドワーク関係
let userLocationMarker = null;
let isGpsTracking = false;
let watchId = null;
let simulatedCoordinates = null;
let lastApproachedEntityId = null;

// 簡易歴史航路GeoJSON（引揚航路）
const historicalGeoJson = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "properties": { "name": "基隆〜那覇 引揚主航路", "type": "repatriation_route", "color": "#2b6cb0" },
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [121.7445, 25.1315], // 基隆港
                    [123.5, 25.6],        // 尖閣諸島付近
                    [125.8, 25.9],        // 宮古北方
                    [127.6714, 26.2125]   // 那覇港
                ]
            }
        },
        {
            "type": "Feature",
            "properties": { "name": "高雄〜那覇 引揚南航路", "type": "repatriation_route", "color": "#2c5282" },
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [120.2790, 22.6180], // 高雄港
                    [122.5, 23.5],
                    [125.0, 24.5],
                    [127.6714, 26.2125]   // 那覇港
                ]
            }
        },
        {
            "type": "Feature",
            "properties": { "name": "馬公〜那覇 引揚西航路", "type": "repatriation_route", "color": "#4a5568" },
            "geometry": {
                "type": "LineString",
                "coordinates": [
                    [119.5664, 23.5658], // 馬公
                    [122.0, 24.2],
                    [127.6714, 26.2125]   // 那覇港
                ]
            }
        }
    ]
};

// ドキュメント読み込み完了時の処理
document.addEventListener("DOMContentLoaded", () => {
    loadHistoricalPlacesData()
        .then(() => {
            initMap();
            initEventListeners();
        });
});

/**
 * 構造化された歴史地名データのロードとマージ
 */
async function loadHistoricalPlacesData() {
    try {
        const response = await fetch('taiwan_historical_places.json');
        if (!response.ok) throw new Error("JSONファイルの取得に失敗しました");
        const places = await response.json();
        mergeKnowledgeBaseAndPlaces(places);
    } catch (error) {
        console.warn("JSONデータのロード失敗。knowledgeBaseからのフォールバックを実行します:", error);
        fallbackEntities();
    }
}

/**
 * 構造化JSONと記述用知識ベースのマージ
 */
function mergeKnowledgeBaseAndPlaces(places) {
    const kb = window.knowledgeBase;
    
    mergedEntities = places.map(place => {
        const kbEntity = kb.entities.find(e => e.id === place.id || e.id === place.historical_name || e.name === place.historical_name);
        return {
            id: place.id,
            historical_name: place.historical_name,
            yomi_ja_kana: place.yomi_ja_kana,
            yomi_ja_romaji: place.yomi_ja_romaji,
            yomi_taiwanese: place.yomi_taiwanese,
            current_chinese_name: place.current_chinese_name,
            current_pinyin: place.current_pinyin,
            current_english: place.current_english,
            latitude: place.latitude,
            longitude: place.longitude,
            level: place.level,
            description: kbEntity ? kbEntity.description : place.historical_context,
            prompts: kbEntity && kbEntity.prompts ? kbEntity.prompts : [
                `${place.historical_name}（当時は ${place.yomi_ja_kana} ）について、覚えていることや地方誌に記された当時の様子を教えてください。`,
                `ここからどのようなルートで引揚げや避難を行いましたか？`
            ],
            links: kbEntity && kbEntity.links ? kbEntity.links : [],
            search_aliases: place.search_aliases || [],
            zoom: kbEntity ? kbEntity.zoom : 13
        };
    });

    kb.entities.forEach(kbEntity => {
        if (!mergedEntities.some(e => e.id === kbEntity.id)) {
            mergedEntities.push({
                id: kbEntity.id,
                historical_name: kbEntity.name,
                yomi_ja_kana: kbEntity.name,
                yomi_ja_romaji: kbEntity.id,
                yomi_taiwanese: "",
                current_chinese_name: kbEntity.name,
                current_pinyin: kbEntity.id,
                current_english: kbEntity.id,
                latitude: kbEntity.coords ? kbEntity.coords[0] : null,
                longitude: kbEntity.coords ? kbEntity.coords[1] : null,
                level: "event",
                description: kbEntity.description,
                prompts: kbEntity.prompts || [],
                links: kbEntity.links || [],
                search_aliases: kbEntity.alternativeNames || [],
                zoom: kbEntity.zoom || 12
            });
        }
    });
}

/**
 * ロード失敗時のフォールバック処理
 */
function fallbackEntities() {
    const kb = window.knowledgeBase;
    mergedEntities = kb.entities.map(e => ({
        id: e.id,
        historical_name: e.name,
        yomi_ja_kana: e.name,
        yomi_ja_romaji: e.id,
        yomi_taiwanese: "",
        current_chinese_name: e.name,
        current_pinyin: e.id,
        current_english: e.id,
        latitude: e.coords ? e.coords[0] : null,
        longitude: e.coords ? e.coords[1] : null,
        level: e.type === "place" ? "city" : "event",
        description: e.description,
        prompts: e.prompts || [],
        links: e.links || [],
        search_aliases: e.alternativeNames || [],
        zoom: e.zoom || 12
    }));
}

/**
 * Leaflet地図の初期化
 */
function initMap() {
    map = L.map('map').setView([25.0, 122.0], 7);

    // 1. 現代地図 (OpenStreetMap)
    const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    // 2. 台湾百年歴史地図 WMTS レイヤー (1904年 明治版台湾堡図)
    const taiwan1904 = L.tileLayer('https://gis.sinica.edu.tw/tileserver/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=JM20K_1904&STYLE=_null&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg', {
        maxZoom: 18,
        attribution: '中央研究院 臺灣百年歷史地圖 (1904)'
    });

    // 3. 台湾百年歴史地図 WMTS レイヤー (1920年 大正版地形図)
    const taiwan1920 = L.tileLayer('https://gis.sinica.edu.tw/tileserver/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=JM50K_1920&STYLE=_null&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg', {
        maxZoom: 18,
        attribution: '中央研究院 臺灣百年歷史地圖 (1920)'
    });

    // タイルのロードエラー検知時にセピア古地図モードへ切り替え
    const handleTileError = (layerName) => {
        if (!warningShown) {
            warningShown = true;
            showMapWarning(layerName);
            enableSepiaMapFilter(true); // 自動でセピア風古地図モードを適用
        }
    };

    taiwan1904.on('tileerror', () => handleTileError("台湾堡図 (1904年)"));
    taiwan1920.on('tileerror', () => handleTileError("大正地形図 (1920年)"));

    // レイヤーマネージャー用オブジェクト
    baseLayers = {
        "現代地図 (OSM)": osm,
        "台湾堡図 (1904年)": taiwan1904,
        "大正地形図 (1920年)": taiwan1920
    };

    // レイヤーコントロールの追加
    L.control.layers(baseLayers, null, { collapsed: false }).addTo(map);

    // デフォルトで古地図レイヤーの不透明度を設定
    const defaultOpacity = parseFloat(document.getElementById("opacity-slider").value) / 100;
    taiwan1904.setOpacity(defaultOpacity);
    taiwan1920.setOpacity(defaultOpacity);

    // アクティブな古地図の追跡とセピアフィルターの適用
    map.on('baselayerchange', (e) => {
        if (e.layer === taiwan1904 || e.layer === taiwan1920) {
            activeHistoricalLayer = e.layer;
            enableSepiaMapFilter(true);
            applyOpacity();
        } else {
            activeHistoricalLayer = null;
            enableSepiaMapFilter(false); // 現代地図のときはフィルター解除
        }
    });

    // 簡易歴史境界・引揚航路 GeoJSON を地図上に永続追加
    renderHistoricalGeoJson();
}

/**
 * 簡易歴史境界・航路の描画
 */
function renderHistoricalGeoJson() {
    L.geoJSON(historicalGeoJson, {
        style: function(feature) {
            return {
                color: feature.properties.color || '#3182ce',
                weight: 3,
                dashArray: '8, 8',
                opacity: 0.6
            };
        },
        onEachFeature: function(feature, layer) {
            if (feature.properties && feature.properties.name) {
                layer.bindPopup(`<strong>歴史的航路:</strong> ${feature.properties.name}`);
            }
        }
    }).addTo(map);
}

/**
 * 地図のセピアフィルター適用制御
 */
function enableSepiaMapFilter(enable) {
    const mapContainer = document.getElementById("map");
    if (enable) {
        mapContainer.classList.add("historical-sepia-filter");
    } else {
        mapContainer.classList.remove("historical-sepia-filter");
    }
}

/**
 * 地図上での警告トースト表示 (古地図読み込みエラー時のフォールバック通知)
 */
function showMapWarning(layerName) {
    const warningDiv = document.createElement("div");
    warningDiv.className = "map-error-toast";
    warningDiv.innerHTML = `
        <div class="toast-header">
            <i class="fa-solid fa-triangle-exclamation"></i> 
            <strong>古地図接続エラー (フォールバック)</strong>
        </div>
        <div class="toast-body">
            「臺灣百年歷史地圖」タイルサーバー (${layerName}) に接続できませんでした。
            <strong>セピア調の疑似古地図モード</strong>に自動移行し、引揚航路 GeoJSON を重ね合わせて表示します。現地フィールドワーク動作に影響はありません。
        </div>
        <button class="toast-close-btn">&times;</button>
    `;

    document.getElementById("pane-map").appendChild(warningDiv);

    warningDiv.querySelector(".toast-close-btn").addEventListener("click", () => {
        warningDiv.remove();
    });

    setTimeout(() => {
        if (warningDiv.parentNode) warningDiv.remove();
    }, 8000);
}

/**
 * 透過度スライダーの適用
 */
function applyOpacity() {
    const slider = document.getElementById("opacity-slider");
    const opacityVal = document.getElementById("opacity-val");
    const value = slider.value;
    opacityVal.innerText = `${value}%`;

    const opacityDecimal = parseFloat(value) / 100;
    
    Object.keys(baseLayers).forEach(key => {
        const layer = baseLayers[key];
        if (layer !== baseLayers["現代地図 (OSM)"]) {
            layer.setOpacity(opacityDecimal);
        }
    });
}

/**
 * イベントリスナーの設定
 */
function initEventListeners() {
    // 透過度スライダー
    document.getElementById("opacity-slider").addEventListener("input", applyOpacity);

    // サンプルセレクター
    document.getElementById("sample-selector").addEventListener("change", (e) => {
        loadSample(e.target.value);
    });

    // AIマークアップボタン
    document.getElementById("btn-markup").addEventListener("click", performMarkup);

    // XML表示切り替えボタン
    document.getElementById("btn-xml-toggle").addEventListener("click", toggleXmlView);

    // 原稿直接入力検知
    const rawTextarea = document.getElementById("raw-transcript");
    rawTextarea.addEventListener("input", () => {
        document.getElementById("btn-markup").disabled = rawTextarea.value.trim() === "";
    });

    // モバイル用タブボタンイベント
    const tabBtns = document.querySelectorAll(".tab-btn");
    tabBtns.forEach(btn => {
        btn.addEventListener("click", (e) => {
            const targetBtn = e.currentTarget;
            const targetTabId = targetBtn.getAttribute("data-tab");
            
            // タブボタンのアクティブ切り替え
            tabBtns.forEach(b => b.classList.remove("active"));
            targetBtn.classList.add("active");

            // ペインのアクティブ切り替え
            const panes = document.querySelectorAll(".pane");
            panes.forEach(pane => {
                if (pane.id === targetTabId) {
                    pane.classList.add("active");
                } else {
                    pane.classList.remove("active");
                }
            });

            // 地図タブが選ばれた際は、 Leaflet の再描画をかけてずれを防ぐ
            if (targetTabId === "pane-map" && map) {
                setTimeout(() => map.invalidateSize(), 150);
            }
        });
    });

    // GPS追跡ボタンイベント
    const btnGpsTrack = document.getElementById("btn-gps-track");
    btnGpsTrack.addEventListener("click", toggleGpsTracking);

    // GPSシミュレーター（位置ワープ）イベント
    const gpsSimulator = document.getElementById("gps-simulator");
    gpsSimulator.addEventListener("change", (e) => {
        simulateGpsLocation(e.target.value);
    });
}

/**
 * サンプルデータの読み込み
 */
function loadSample(sampleId) {
    const sample = window.knowledgeBase.samples.find(s => s.id === sampleId);
    if (!sample) return;

    currentSpeakerData = sample;

    const rawTextarea = document.getElementById("raw-transcript");
    rawTextarea.value = sample.text;

    document.getElementById("btn-markup").disabled = false;
    document.getElementById("btn-xml-toggle").disabled = true;

    document.getElementById("editor-raw-container").classList.remove("hidden");
    document.getElementById("editor-markup-container").classList.add("hidden");
    document.getElementById("editor-xml-container").classList.add("hidden");
    document.getElementById("btn-xml-toggle").innerHTML = '<i class="fa-solid fa-code"></i> XML表示';

    clearMapObjects();
    renderTimeline(sample);
    renderMapRoute(sample);
    resetAssistant();
}

/**
 * マップ上のオブジェクトをクリア
 */
function clearMapObjects() {
    mapMarkers.forEach(m => map.removeLayer(m));
    mapMarkers = [];
    if (routeLine) {
        map.removeLayer(routeLine);
        routeLine = null;
    }
}

/**
 * タイムラインの描画
 */
function renderTimeline(sample) {
    const track = document.getElementById("timeline-track");
    const speakerLabel = document.getElementById("timeline-speaker");

    track.innerHTML = "";
    speakerLabel.innerText = sample.speaker;

    if (!sample.timeline || sample.timeline.length === 0) {
        track.innerHTML = '<div class="timeline-empty-message">タイムラインデータがありません</div>';
        return;
    }

    sample.timeline.forEach((step, idx) => {
        const stepEl = document.createElement("div");
        stepEl.className = "timeline-step";
        stepEl.setAttribute("data-idx", idx);
        
        const matchEntity = mergedEntities.find(e => e.id === step.placeId);
        const yomiHint = matchEntity ? ` / ${matchEntity.yomi_ja_kana}` : "";

        stepEl.innerHTML = `
            <div class="timeline-step-date">${step.date}</div>
            <div class="timeline-step-title" title="${step.placeName}${yomiHint}"><i class="fa-solid fa-location-dot"></i> ${step.placeName}</div>
            <div class="timeline-step-desc">${step.event}</div>
        `;

        stepEl.addEventListener("click", () => {
            focusTimelineStep(idx);
            // モバイル時は、タイムラインタップ後に自動で地図が見えるようにする
            if (window.innerWidth <= 768) {
                // 地図タブをアクティブにする
                document.querySelector('[data-tab="pane-map"]').click();
            }
        });

        track.appendChild(stepEl);
    });
}

/**
 * タイムラインステップのフォーカス
 */
function focusTimelineStep(idx) {
    if (!currentSpeakerData || !currentSpeakerData.timeline[idx]) return;
    
    const steps = document.querySelectorAll(".timeline-step");
    steps.forEach((step, i) => {
        if (i === idx) {
            step.classList.add("active");
            step.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        } else {
            step.classList.remove("active");
        }
    });

    const stepData = currentSpeakerData.timeline[idx];
    
    if (stepData.coords) {
        const entity = mergedEntities.find(e => e.id === stepData.placeId);
        const zoom = entity ? entity.zoom : 13;
        map.setView(stepData.coords, zoom);
        
        const marker = mapMarkers.find(m => {
            const latlng = m.getLatLng();
            return Math.abs(latlng.lat - stepData.coords[0]) < 0.001 && 
                   Math.abs(latlng.lng - stepData.coords[1]) < 0.001;
        });
        if (marker) {
            marker.openPopup();
        }

        if (stepData.placeId) {
            showKnowledge(stepData.placeId);
        }
    }
}

/**
 * 地図上へのルートとマーカーの描画
 */
function renderMapRoute(sample) {
    if (!sample.timeline || sample.timeline.length === 0) return;

    const latlngs = [];

    sample.timeline.forEach((step, idx) => {
        if (step.coords) {
            latlngs.push(step.coords);

            const markerColor = step.placeId === "naha_port" || step.placeId === "naha" || step.placeId === "itoman" ? "#d95b43" : "#1a365d";
            const htmlIcon = L.divIcon({
                className: 'custom-map-icon',
                html: `<div style="background-color: ${markerColor}; width: 14px; height: 14px; border-radius: 50%; border: 2px solid white; box-shadow: 0 2px 5px rgba(0,0,0,0.4);"></div>`,
                iconSize: [14, 14],
                iconAnchor: [7, 7]
            });

            const marker = L.marker(step.coords, { icon: htmlIcon })
                .bindPopup(`<strong>${step.placeName}</strong><br>${step.date}<br>${step.event}`)
                .addTo(map);

            marker.on('click', () => {
                focusTimelineStep(idx);
            });

            mapMarkers.push(marker);
        }
    });

    if (latlngs.length > 1) {
        routeLine = L.polyline(latlngs, {
            color: '#d95b43',
            weight: 3,
            opacity: 0.8,
            dashArray: '5, 8'
        }).addTo(map);

        map.fitBounds(routeLine.getBounds(), { padding: [40, 40] });
    } else if (latlngs.length === 1) {
        map.setView(latlngs[0], 12);
    }
}

/**
 * AIによるマークアップ処理（ヨミからの推測・動的キーワード検出）
 */
function performMarkup() {
    const rawText = document.getElementById("raw-transcript").value;
    if (!rawText.trim()) return;

    const btnXmlToggle = document.getElementById("btn-xml-toggle");
    btnXmlToggle.disabled = false;

    const editorRaw = document.getElementById("editor-raw-container");
    const editorMarkup = document.getElementById("editor-markup-container");
    const markupPreview = document.getElementById("markup-preview");
    const xmlOutput = document.getElementById("xml-output");

    editorRaw.classList.add("hidden");
    editorMarkup.classList.remove("hidden");

    const dynamicTei = generateDynamicTei(rawText);
    xmlOutput.value = dynamicTei;
    markupPreview.innerHTML = convertTeiXmlToHtml(dynamicTei);

    attachTagEvents();
    autoDisplayFirstKnowledge();
}

/**
 * 動的なTEI XMLの自動生成 (ヨミ・旧名による曖昧マッチングと場所解決)
 */
function generateDynamicTei(text) {
    let paragraphsText = text.split("\n\n");

    const processedParagraphs = paragraphsText.map(para => {
        let pText = para.trim();
        if (!pText) return "";

        mergedEntities.forEach(entity => {
            const searchWords = [
                entity.historical_name,
                entity.yomi_ja_kana,
                entity.current_chinese_name,
                ...(entity.search_aliases || [])
            ];

            const uniqueWords = [...new Set(searchWords)].filter(w => w && w.length >= 2)
                               .sort((a, b) => b.length - a.length);

            uniqueWords.forEach(word => {
                const escapedWord = word.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                const regex = new RegExp(`(?<!<[^>]*)(${escapedWord})(?![^<]*>)`, 'g');
                
                if (entity.level === "event") {
                    pText = pText.replace(regex, `<event ref="#${entity.id}">$1</event>`);
                } else {
                    pText = pText.replace(regex, `<placeName ref="#${entity.id}">$1</placeName>`);
                }
            });
        });

        const dateRegex = /(昭和\d+年\d*月?|大正\d+年\d*月?|明治\d+年\d*月?|\d{4}年\d*月?)/g;
        pText = pText.replace(dateRegex, `<date>$1</date>`);

        return `<p>${pText}</p>`;
    }).filter(p => p !== "");

    const paragraphsXml = processedParagraphs.join("\n        ");

    return `<?xml version="1.0" encoding="UTF-8"?>
<TEI xmlns="http://www.tei-c.org/ns/1.0">
  <teiHeader>
    <fileDesc>
      <titleStmt>
        <title>口述記録ドラフト (歴史地名・ヨミ推測マークアップ)</title>
        <respStmt>
          <resp>Historical Toponym & Yomi Parser</resp>
          <name>歴史GISマッピング開発共同チーム (デモ)</name>
        </respStmt>
      </titleStmt>
      <publicationStmt>
        <publisher>琉球大学 人文社会学部</publisher>
      </publicationStmt>
      <sourceDesc>
        <p>ヨミ・旧名推測アルゴリズムによりマークアップ生成</p>
      </sourceDesc>
    </fileDesc>
  </teiHeader>
  <text>
    <body>
      <u>
        <speaker>${currentSpeakerData ? currentSpeakerData.speaker : '話者'}</speaker>
        ${paragraphsXml}
      </u>
    </body>
  </text>
</TEI>`;
}

/**
 * TEI XML をプレビュー用HTMLに変換 (地名ヨミのヒントツールチップなどを動的付与)
 */
function convertTeiXmlToHtml(xmlText) {
    let html = xmlText;

    const bodyStart = html.indexOf("<body>");
    const bodyEnd = html.indexOf("</body>");
    if (bodyStart !== -1 && bodyEnd !== -1) {
        html = html.substring(bodyStart + 6, bodyEnd);
    }

    html = html.replace(/<speaker>([\s\S]*?)<\/speaker>/g, '<span class="tei-speaker">$1</span>');
    html = html.replace(/<u>/g, '<div class="tei-u">');
    html = html.replace(/<\/u>/g, '</div>');
    html = html.replace(/<p>/g, '<p class="tei-p">');
    html = html.replace(/<\/p>/g, '</p>');
    
    html = html.replace(/<placeName\s+ref="#(.*?)"\s*>([\s\S]*?)<\/placeName>/g, (match, id, text) => {
        const entity = mergedEntities.find(e => e.id === id);
        const tooltip = entity ? `当時ヨミ: ${entity.yomi_ja_kana} (現: ${entity.current_chinese_name})` : "";
        return `<span class="tei-placeName" data-id="${id}" data-type="place" title="${tooltip}">${text}</span>`;
    });

    html = html.replace(/<event\s+ref="#(.*?)"\s*>([\s\S]*?)<\/event>/g, (match, id, text) => {
        const entity = mergedEntities.find(e => e.id === id);
        const tooltip = entity ? `歴史情報: ${entity.historical_name}` : "";
        return `<span class="tei-event" data-id="${id}" data-type="event" title="${tooltip}">${text}</span>`;
    });

    html = html.replace(/<date\s*(?:when=".*?")?\s*>([\s\S]*?)<\/date>/g, '<span class="tei-date">$1</span>');

    return html;
}

/**
 * マークアップされた各要素へのクリックイベント付与
 */
function attachTagEvents() {
    const tags = document.querySelectorAll(".tei-placeName, .tei-event");
    tags.forEach(tag => {
        tag.addEventListener("click", () => {
            const entityId = tag.getAttribute("data-id");
            if (!entityId || entityId === "unknown") return;

            const entity = mergedEntities.find(e => e.id === entityId);
            if (entity) {
                if (entity.latitude && entity.longitude) {
                    map.setView([entity.latitude, entity.longitude], entity.zoom || 13);

                    if (currentSpeakerData && currentSpeakerData.timeline) {
                        const stepIdx = currentSpeakerData.timeline.findIndex(s => s.placeId === entityId);
                        if (stepIdx !== -1) {
                            focusTimelineStep(stepIdx);
                            return;
                        }
                    }
                }
                showKnowledge(entityId);
                
                // モバイル表示のときは自動で「ガイド」タブを開いて見せる
                if (window.innerWidth <= 768) {
                    document.querySelector('[data-tab="pane-assistant"]').click();
                }
            }
        });
    });
}

/**
 * 最初のエンティティの自動表示
 */
function autoDisplayFirstKnowledge() {
    const firstTag = document.querySelector(".tei-placeName, .tei-event");
    if (firstTag) {
        const entityId = firstTag.getAttribute("data-id");
        if (entityId) {
            showKnowledge(entityId);
        }
    }
}

/**
 * XMLとプレビュー表示のトグル
 */
function toggleXmlView() {
    const btnXmlToggle = document.getElementById("btn-xml-toggle");
    const editorMarkup = document.getElementById("editor-markup-container");
    const editorXml = document.getElementById("editor-xml-container");

    if (editorMarkup.classList.contains("hidden")) {
        editorMarkup.classList.remove("hidden");
        editorXml.classList.add("hidden");
        btnXmlToggle.innerHTML = '<i class="fa-solid fa-code"></i> XML表示';
    } else {
        editorMarkup.classList.add("hidden");
        editorXml.classList.remove("hidden");
        btnXmlToggle.innerHTML = '<i class="fa-solid fa-file-lines"></i> プレビュー';
    }
}

/**
 * アシスタントペインの初期化
 */
function resetAssistant() {
    const assistant = document.getElementById("assistant-content");
    assistant.innerHTML = `
        <div class="welcome-card">
            <i class="fa-solid fa-circle-info welcome-icon"></i>
            <h3>研究・聞き取り支援</h3>
            <p>口述テキストを入力し、<strong>「AIマークアップ」</strong>を実行してください。語り手の発話内にある当時の古い呼称やヨミから、現在の位置を自動推測して地図上にマークします。</p>
            <p class="tip"><i class="fa-solid fa-language"></i> <strong>ヨミ対応例:</strong><br>「キールン」➔ 基隆港へ紐づけ<br>「タイショウマチ」➔ 台北の大正町地区へ紐づけ</p>
        </div>
    `;
}

/**
 * 歴史ナレッジカードと問いかけプロンプトの動的描画
 */
function showKnowledge(entityId) {
    const entity = mergedEntities.find(e => e.id === entityId);
    if (!entity) return;

    const assistant = document.getElementById("assistant-content");
    assistant.innerHTML = "";

    const typeLabel = entity.level === "event" ? "歴史用語" : "地理情報";
    const typeIcon = entity.level === "event" ? "fa-landmark" : "fa-map-pin";

    // 外部リンク
    let linksHtml = "";
    if (entity.links && entity.links.length > 0) {
        linksHtml = `
            <div class="knowledge-links">
                <strong><i class="fa-solid fa-link"></i> 外部史料リンク:</strong><br>
                ${entity.links.map(l => `<a href="${l.url}" target="_blank" class="knowledge-link-item">${l.label} <i class="fa-solid fa-up-right-from-square"></i></a>`).join("<br>")}
            </div>
        `;
    }

    // 質問プロンプト
    let promptsHtml = "";
    if (entity.prompts && entity.prompts.length > 0) {
        promptsHtml = `
            <div class="prompt-section">
                <h4><i class="fa-solid fa-circle-question"></i> 現地フィールドワーク用観察・問いかけ案</h4>
                <ul class="prompt-list">
                    ${entity.prompts.map(p => `<li class="prompt-item" title="クリックしてコピー">${p}</li>`).join("")}
                </ul>
            </div>
        `;
    }

    // ヨミ・旧名解説情報（辞書情報）
    let toponymHtml = "";
    if (entity.level !== "event") {
        const levelLabels = {
            "port": "港湾",
            "town_district": "町区・地区",
            "mining_town": "鉱山街",
            "port_town": "港町",
            "island_village": "離島集落",
            "agricultural_village": "農業集落",
            "city": "主要都市"
        };
        const levelLabel = levelLabels[entity.level] || entity.level;

        toponymHtml = `
            <div class="toponym-badge-container">
                <span class="toponym-badge" title="当時の日本語ヨミ">呼称ヨミ: <strong>${entity.yomi_ja_kana}</strong> (${entity.yomi_ja_romaji})</span>
                ${entity.yomi_taiwanese ? `<span class="toponym-badge" title="台湾語発音">台湾語: <strong>${entity.yomi_taiwanese}</strong></span>` : ""}
                <span class="toponym-badge" title="現在の漢字表記とピンイン">現在: <strong>${entity.current_chinese_name}</strong></span>
                <span class="toponym-badge" title="歴史区分レベル">分類: <strong>${levelLabel}</strong></span>
            </div>
        `;
    }

    const card = document.createElement("div");
    card.className = "knowledge-card";
    card.innerHTML = `
        <div class="knowledge-card-header">
            <div class="knowledge-card-title"><i class="fa-solid ${typeIcon}"></i> ${entity.historical_name}</div>
            <div class="knowledge-card-type">${typeLabel}</div>
        </div>
        <div class="knowledge-card-body">
            ${toponymHtml}
            <div class="knowledge-card-desc" style="margin-top: 8px; font-size: 13px; line-height: 1.6; color: #2d3748;">${entity.description}</div>
            ${linksHtml}
            ${promptsHtml}
        </div>
    `;

    assistant.appendChild(card);

    // コピーイベント追加
    const promptItems = card.querySelectorAll(".prompt-item");
    promptItems.forEach(item => {
        item.addEventListener("click", () => {
            const textToCopy = item.innerText;
            navigator.clipboard.writeText(textToCopy).then(() => {
                const originalText = item.innerHTML;
                item.innerHTML = `<span style="color: #2b6cb0;"><i class="fa-solid fa-check"></i> コピーしました！</span>`;
                setTimeout(() => {
                    item.innerHTML = originalText;
                }, 1500);
            }).catch(err => {
                console.error("コピー失敗: ", err);
            });
        });
    });
}

/**
 * =========================================================================
 * フィールドワーク向け GPS 機能 ＆ 接近自動ガイド処理
 * =========================================================================
 */

/**
 * GPS 追跡のトグル
 */
function toggleGpsTracking() {
    const btn = document.getElementById("btn-gps-track");
    
    if (isGpsTracking) {
        // OFFにする
        isGpsTracking = false;
        btn.classList.remove("active");
        btn.innerHTML = '<i class="fa-solid fa-location-crosshairs"></i> GPS追跡: OFF';
        if (watchId !== null) {
            navigator.geolocation.clearWatch(watchId);
            watchId = null;
        }
        if (userLocationMarker) {
            map.removeLayer(userLocationMarker);
            userLocationMarker = null;
        }
        simulatedCoordinates = null;
        document.getElementById("gps-simulator").value = "";
    } else {
        // ONにする
        isGpsTracking = true;
        btn.classList.add("active");
        btn.innerHTML = '<i class="fa-solid fa-location-crosshairs"></i> GPS追跡: ON';
        
        if (navigator.geolocation) {
            watchId = navigator.geolocation.watchPosition(
                updateUserLocation,
                handleGpsError,
                { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
            );
        } else {
            alert("このブラウザはGPS位置情報をサポートしていません。疑似GPSをお試しください。");
            isGpsTracking = false;
            btn.classList.remove("active");
            btn.innerHTML = '<i class="fa-solid fa-location-crosshairs"></i> GPS追跡: OFF';
        }
    }
}

/**
 * GPS 位置更新イベント処理
 */
function updateUserLocation(position) {
    const lat = simulatedCoordinates ? simulatedCoordinates[0] : position.coords.latitude;
    const lng = simulatedCoordinates ? simulatedCoordinates[1] : position.coords.longitude;

    const latlng = [lat, lng];

    // マーカーの作成・更新（パルスアニメーション付きカスタムマーカー）
    if (!userLocationMarker) {
        const pulseIcon = L.divIcon({
            className: 'gps-pulse-marker-container',
            html: '<div class="gps-pulse-marker"></div>',
            iconSize: [14, 14],
            iconAnchor: [7, 7]
        });
        userLocationMarker = L.marker(latlng, { icon: pulseIcon }).addTo(map);
        userLocationMarker.bindPopup("修学旅行生 現在地").openPopup();
    } else {
        userLocationMarker.setLatLng(latlng);
    }

    // マップの中心移動 (追従)
    if (isGpsTracking) {
        map.setView(latlng, map.getZoom() < 13 ? 13 : map.getZoom());
    }

    // 歴史スポット接近検知 (1km以内の検知)
    checkSpotsProximity(lat, lng);
}

/**
 * 接近検知ロジック
 */
function checkSpotsProximity(userLat, userLng) {
    let nearestSpot = null;
    let minDistance = Infinity;

    mergedEntities.forEach(entity => {
        if (entity.latitude && entity.longitude && entity.level !== "event") {
            const dist = getDistance(userLat, userLng, entity.latitude, entity.longitude);
            if (dist < minDistance) {
                minDistance = dist;
                nearestSpot = entity;
            }
        }
    });

    // 500m以内に接近した場合の処理
    const proximityThreshold = 500; // メートル
    if (nearestSpot && minDistance <= proximityThreshold) {
        // 重複通知の回避
        if (lastApproachedEntityId !== nearestSpot.id) {
            lastApproachedEntityId = nearestSpot.id;
            triggerProximityNotification(nearestSpot, minDistance);
        }
    } else {
        lastApproachedEntityId = null; // 圏外に出た
    }
}

/**
 * 2地点間の距離計算 (ハバーシン公式)
 */
function getDistance(lat1, lon1, lat2, lon2) {
    const R = 6371; // 地球半径 (km)
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c * 1000; // メートル換算
}

/**
 * スポット接近アラート＆自動タブ誘導
 */
function triggerProximityNotification(entity, distance) {
    // 接近ポップアップ警告の表示
    const warningDiv = document.createElement("div");
    warningDiv.className = "map-error-toast";
    warningDiv.style.borderLeft = "5px solid #3182ce"; // 青色
    warningDiv.innerHTML = `
        <div class="toast-header" style="color: #3182ce;">
            <i class="fa-solid fa-bullhorn animate-bounce"></i> 
            <strong>歴史スポット接近！ (${Math.round(distance)}m)</strong>
        </div>
        <div class="toast-body">
            現在地は歴史スポット<strong>「${entity.historical_name}」</strong>の付近です。<br>
            「ガイド」タブで、地方誌に記された当時の様子とフィールドワーク観察案を確認しましょう。
        </div>
        <button class="toast-close-btn">&times;</button>
    `;

    document.getElementById("pane-map").appendChild(warningDiv);

    warningDiv.querySelector(".toast-close-btn").addEventListener("click", () => {
        warningDiv.remove();
    });

    // 自動で該当スポットの知識を表示
    showKnowledge(entity.id);

    // モバイルの場合は自動で「ガイド」タブに切り替え
    if (window.innerWidth <= 768) {
        setTimeout(() => {
            document.querySelector('[data-tab="pane-assistant"]').click();
        }, 1500); // 警告トーストを地図で見せてから1.5秒後にガイドに切り替える
    }

    setTimeout(() => {
        if (warningDiv.parentNode) warningDiv.remove();
    }, 6000);
}

/**
 * GPSエラーハンドリング
 */
function handleGpsError(error) {
    console.warn("GPS取得エラー:", error);
    // 実機でのエラー対策として、位置情報が取得できない場合はトーストを出し、自動的にOFFにする
    alert("GPS位置情報の取得に失敗しました。位置サービスが有効であるかご確認ください。PCブラウザ等の場合は「疑似GPS」セレクトボックスをお試しください。");
    toggleGpsTracking(); // TrackingをOFFに
}

/**
 * デバッグ用疑似GPSシミュレータ (位置ワープ)
 */
function simulateGpsLocation(entityId) {
    if (!entityId) {
        simulatedCoordinates = null;
        return;
    }

    const entity = mergedEntities.find(e => e.id === entityId);
    if (!entity || !entity.latitude || !entity.longitude) return;

    simulatedCoordinates = [entity.latitude, entity.longitude];

    // GPS追跡がOFFの場合は、強制的にONにする
    if (!isGpsTracking) {
        toggleGpsTracking();
    }

    // 擬似的な位置更新を即座に呼び出し
    updateUserLocation({});
}
