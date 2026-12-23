// Keep the dashboard controls independent of the active map provider.
export async function provider() {
  // Keep local tracking available if Google rejects the project configuration.
  if (new URLSearchParams(location.search).get("map") === "osm") return null;
  window.gm_authFailure = () => {
    const url = new URL(location.href);
    url.searchParams.set("map", "osm");
    location.replace(url);
  };
  const { browserKey } = await fetch("/demo/config").then((r) => r.json());
  if (!browserKey) return null;
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    window.tomatoMapReady = resolve;
    script.onerror = reject;
    script.src =
      "https://maps.googleapis.com/maps/api/js?loading=async&v=weekly&callback=tomatoMapReady&key=" +
      encodeURIComponent(browserKey);
    document.head.append(script);
  });
  const { Map: GoogleMap, Polyline } = await google.maps.importLibrary("maps");
  const { AdvancedMarkerElement } = await google.maps.importLibrary("marker");
  const literal = ([lat, lng]) => ({ lat, lng });
  class Surface {
    layers = new Set();
    constructor(id) {
      this.id = id;
    }
    get native() {
      return (this.instance ??= new GoogleMap(
        document.getElementById(this.id),
        {
          center: { lat: 12.9716, lng: 77.5946 },
          zoom: 13,
          mapId: "DEMO_MAP_ID",
          disableDefaultUI: true,
          clickableIcons: false,
          gestureHandling: this.id === "route" ? "cooperative" : "greedy",
          maxZoom: 18,
          minZoom: 10,
        },
      ));
    }
    invalidateSize() {
      return this;
    }
    fitBounds(points, opts) {
      const box = new google.maps.LatLngBounds();
      points.forEach((p) => box.extend(literal(p)));
      this.native.fitBounds(box, opts.padding[0]);
    }
    zoomIn() {
      this.native.setZoom(this.native.getZoom() + 1);
    }
    zoomOut() {
      this.native.setZoom(this.native.getZoom() - 1);
    }
    setView(pos, zoom) {
      this.native.setCenter(literal(pos));
      this.native.setZoom(zoom);
    }
    distance(a, b) {
      return window.L.latLng(a).distanceTo(b);
    }
    eachLayer(cb) {
      this.layers.forEach(cb);
    }
    removeLayer(layer) {
      layer.remove();
    }
  }
  class Layer {
    addTo(surface) {
      this.surface = surface;
      this.attach(surface.native);
      surface.layers.add(this);
      return this;
    }
    remove() {
      cancelAnimationFrame(this.frame);
      this.attach(null);
      this.surface.layers.delete(this);
    }
  }
  class Pin extends Layer {
    attach(map) {
      this.item.map = map;
    }
    constructor(pos, opts) {
      super();
      this.item = new AdvancedMarkerElement({
        position: literal(pos),
        anchorTop: "-50%",
        zIndex: opts.zIndexOffset || 1,
      });
      this.setIcon(opts.icon);
    }
    setIcon(icon) {
      const el = document.createElement("div");
      el.style.width = el.style.height = icon.iconSize[0] + "px";
      el.innerHTML = icon.html;
      this.item.replaceChildren(el);
    }
    bindTooltip(text) {
      this.item.title = text;
      return this;
    }
    on(name, fn) {
      this.item.gmpClickable = true;
      this.item.addEventListener("gmp-" + name, fn);
      return this;
    }
    openTooltip() {
      this.item.focus();
    }
    getLatLng() {
      return literal([this.item.position.lat, this.item.position.lng]);
    }
    setLatLng(pos) {
      this.item.position = literal(pos);
    }
  }
  class Line extends Layer {
    attach(map) {
      this.item.setMap(map);
    }
    constructor(points, style) {
      super();
      this.item = new Polyline({
        path: points.map(literal),
        strokeWeight: style.weight,
        strokeColor: style.color,
        clickable: false,
      });
    }
    setLatLngs(points) {
      this.item.setPath(points.map(literal));
    }
  }
  return {
    Surface,
    TileLayer: class {},
    divIcon: (opts) => opts,
    marker: (p, opts) => new Pin(p, opts),
    circleMarker: (p, opts) =>
      new Pin(p, {
        icon: {
          iconSize: [10],
          html:
            '<span class="pin" style="background:' +
            opts.fillColor +
            '"></span>',
        },
      }),
    polyline: (p, opts) => new Line(p, opts),
  };
}
