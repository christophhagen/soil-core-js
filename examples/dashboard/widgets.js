import { parsePath, Value } from "../../src/index.js";

/** Register custom elements that show and change data of a storage */
export function defineWidgets(storage) {

    /** The common parts of all widgets */
    class Widget extends HTMLElement {

        #stop = null;

        connectedCallback() {
            const label = element("label", "label", this.getAttribute("label") ?? this.getAttribute("path"));
            this.content = element("div");
            this.detail = element("div", "detail");
            this.replaceChildren(label, this.content, this.detail);
            this.render(label);
            this.#stop = this.start(parsePath(this.getAttribute("path")));
        }

        disconnectedCallback() {
            this.#stop?.();
            this.#stop = null;
        }

        get path() { return parsePath(this.getAttribute("path")); }

        format(value) {
            if (value === null) return "–";
            const text = value.type === "double" ? value.content.toLocaleString(undefined, { maximumFractionDigits: 2 }) : value.toString();
            return [text, this.getAttribute("unit")].filter(Boolean).join(" ");
        }

        showTime(sample) {
            this.showDetail(sample ? sample.date.toLocaleTimeString() : "No data");
        }

        showError = (error) => this.showDetail(error.message, true);

        showDetail(text, isError = false) {
            this.detail.textContent = text;
            this.detail.classList.toggle("error", isError);
        }

        /** Connect the label to an input */
        addInput(label, input) {
            input.id = `input${this.path.map((component) => `-${component}`).join("")}`;
            label.htmlFor = input.id;
        }
    }

    /** Shows the current value */
    class ValueWidget extends Widget {

        render() {
            this.content.className = "value";
        }

        start(path) {
            return storage.watch(path, (sample) => {
                this.content.textContent = this.format(sample?.value ?? null);
                this.showTime(sample);
            }, { onError: this.showError });
        }
    }

    /** Shows and changes a boolean (an integer with the value 0 or 1) */
    class ToggleWidget extends Widget {

        render(label) {
            this.input = element("input");
            this.input.type = "checkbox";
            this.addInput(label, this.input);
            this.content.append(this.input);
            this.input.onchange = () => storage.write(this.path, this.input.checked).catch((error) => {
                this.input.checked = this.current;
                this.showError(error);
            });
        }

        start(path) {
            return storage.watch(path, (sample) => {
                this.current = Boolean(sample?.value.number);
                this.input.checked = this.current;
                this.showTime(sample);
            }, { onError: this.showError });
        }
    }

    /** Shows and changes a number */
    class SliderWidget extends Widget {

        #isChanging = false;

        render(label) {
            this.text = element("div", "value");
            this.input = element("input");
            this.input.type = "range";
            for (const name of ["min", "max", "step"]) {
                if (this.hasAttribute(name)) this.input.setAttribute(name, this.getAttribute(name));
            }
            this.addInput(label, this.input);
            this.content.append(this.text, this.input);
            this.input.oninput = () => {
                this.#isChanging = true;
                this.text.textContent = this.format(this.value);
            };
            this.input.onchange = () => {
                this.#isChanging = false;
                storage.write(this.path, this.value).catch(this.showError);
            };
        }

        /** Always write doubles, since `Value.from()` would convert whole numbers to integers */
        get value() { return Value.double(this.input.valueAsNumber); }

        start(path) {
            return storage.watch(path, (sample) => {
                this.showTime(sample);
                // Don't move the slider while it's being dragged
                if (this.#isChanging) return;
                this.text.textContent = this.format(sample?.value ?? null);
                if (sample) this.input.value = sample.value.number;
            }, { onError: this.showError });
        }
    }

    /** Shows the recent history of a number */
    class ChartWidget extends Widget {

        #points = [];
        /** The time selected using the pointer or keyboard */
        #selected = null;

        render() {
            this.text = element("div", "value");
            this.svg = svg("svg", { tabindex: 0, role: "img" });
            this.content.append(this.text, this.svg);
            this.svg.onpointermove = (event) => {
                const { left, width } = this.svg.getBoundingClientRect();
                this.#selected = this.#time((event.clientX - left) / width);
                this.#draw();
            };
            this.svg.onpointerleave = this.svg.onblur = () => {
                this.#selected = null;
                this.#draw();
            };
            this.svg.onkeydown = (event) => {
                const offset = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
                if (!offset || this.#points.length === 0) return;
                event.preventDefault();
                const index = this.#selected === null ? this.#points.length - 1 : this.#points.indexOf(this.#nearest()) + offset;
                this.#selected = this.#points[Math.max(0, Math.min(this.#points.length - 1, index))].time;
                this.#draw();
            };
        }

        start(path) {
            const duration = Number(this.getAttribute("duration") ?? 60);
            const resize = new ResizeObserver(() => this.#draw());
            resize.observe(this.svg);
            const stop = storage.watchSamples(path, (samples) => {
                this.#points = samples
                    .filter(({ value }) => Number.isFinite(value.number))
                    .map(({ value, time, date }) => ({ value, time, date, number: value.number }));
                this.#draw();
            }, { duration, onError: this.showError });
            return () => {
                stop();
                resize.disconnect();
            };
        }

        #time(fraction) {
            const first = this.#points[0]?.time ?? 0;
            return first + fraction * ((this.#points.at(-1)?.time ?? 0) - first);
        }

        #nearest() {
            const distance = (point) => Math.abs(point.time - this.#selected);
            return this.#points.reduce((best, point) => (distance(point) < distance(best) ? point : best));
        }

        #draw() {
            const points = this.#points;
            const { width, height } = this.svg.getBoundingClientRect();
            this.svg.replaceChildren();
            if (points.length === 0 || width === 0) {
                this.text.textContent = this.format(null);
                this.showTime(null);
                return;
            }
            const numbers = points.map(({ number }) => number);
            const [min, max] = [Math.min(...numbers), Math.max(...numbers)];
            const [first, last] = [points[0].time, points.at(-1).time];
            const margin = 18;
            const x = ({ time }) => 5 + (last > first ? (time - first) / (last - first) : 1) * (width - 10);
            const y = ({ number }) => height - margin - (max > min ? (number - min) / (max - min) : 0.5) * (height - 2 * margin);

            for (const [line, text, number] of [[margin, margin - 5, max], [height - margin, height - 4, min]]) {
                this.svg.append(svg("line", { class: "grid", x1: 0, x2: width, y1: line, y2: line }));
                const label = svg("text", { x: 0, y: text });
                label.textContent = this.format(Value.double(number));
                this.svg.append(label);
            }
            this.svg.append(svg("polyline", { class: "line", points: points.map((point) => `${x(point)},${y(point)}`).join(" ") }));

            const point = this.#selected === null ? points.at(-1) : this.#nearest();
            if (this.#selected !== null) {
                this.svg.append(svg("line", { class: "crosshair", x1: x(point), x2: x(point), y1: margin, y2: height - margin }));
            }
            this.svg.append(svg("circle", { class: "marker", cx: x(point), cy: y(point), r: 5 }));

            this.text.textContent = this.format(point.value);
            this.showDetail(`${point.date.toLocaleTimeString()} · ${points.length} samples`);
            this.svg.setAttribute("aria-label", `${this.getAttribute("label")}: ${this.format(point.value)}`);
        }
    }

    customElements.define("soil-value", ValueWidget);
    customElements.define("soil-toggle", ToggleWidget);
    customElements.define("soil-slider", SliderWidget);
    customElements.define("soil-chart", ChartWidget);
}

function element(name, className = "", text = "") {
    const result = document.createElement(name);
    result.className = className;
    result.textContent = text;
    return result;
}

function svg(name, attributes) {
    const result = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attributes)) {
        result.setAttribute(key, value);
    }
    return result;
}
