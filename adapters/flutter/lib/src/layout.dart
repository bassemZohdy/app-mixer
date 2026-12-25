import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/widgets.dart';

/// How a child of a [ShrinkingRow] takes part in the width of the row.
enum RowSlotKind {
  /// As wide as its content. Gives up width in proportion to it when the row is too narrow.
  shrinks,

  /// Like [shrinks], and shares the width that the other children leave.
  grows,

  /// Keeps the width it takes by itself, for a widget that cannot be measured before its layout.
  fixed,
}

class RowSlotData extends ContainerBoxParentData<RenderBox> {
  RowSlotKind kind = RowSlotKind.shrinks;
}

/// Says how its child takes part in the width of the surrounding [ShrinkingRow].
class RowSlot extends ParentDataWidget<RowSlotData> {
  const RowSlot({super.key, required this.kind, required super.child});
  final RowSlotKind kind;

  @override
  void applyParentData(RenderObject renderObject) {
    final data = renderObject.parentData! as RowSlotData;
    if (data.kind == kind) return;
    data.kind = kind;
    renderObject.parent?.markNeedsLayout();
  }

  @override
  Type get debugTypicalAncestorWidgetClass => ShrinkingRow;
}

/// A row that divides its width as CSS does for `flex: 0 1 auto`, which the web renderer uses.
///
/// Flutter's own `Row` with `Flexible` children limits each child to an equal share, so a long text wraps beside a
/// short one although there is room. Here every child gets the width of its content. Only if the row is too narrow, all
/// give up width in proportion to their content, and no word is broken as long as the longest words fit.
class ShrinkingRow extends MultiChildRenderObjectWidget {
  const ShrinkingRow({super.key, required this.justify, required this.align, super.children});
  final MainAxisAlignment justify;
  final CrossAxisAlignment align;

  @override
  RenderShrinkingRow createRenderObject(BuildContext context) => RenderShrinkingRow(justify, align, Directionality.of(context));

  @override
  void updateRenderObject(BuildContext context, RenderShrinkingRow renderObject) {
    renderObject
      ..justify = justify
      ..align = align
      ..textDirection = Directionality.of(context);
  }
}

class RenderShrinkingRow extends RenderBox
    with ContainerRenderObjectMixin<RenderBox, RowSlotData>, RenderBoxContainerDefaultsMixin<RenderBox, RowSlotData> {
  RenderShrinkingRow(this._justify, this._align, this._textDirection);
  MainAxisAlignment _justify;
  CrossAxisAlignment _align;
  TextDirection _textDirection;

  set justify(MainAxisAlignment value) {
    if (_justify == value) return;
    _justify = value;
    markNeedsLayout();
  }

  set align(CrossAxisAlignment value) {
    if (_align == value) return;
    _align = value;
    markNeedsLayout();
  }

  set textDirection(TextDirection value) {
    if (_textDirection == value) return;
    _textDirection = value;
    markNeedsLayout();
  }

  @override
  void setupParentData(RenderBox child) {
    if (child.parentData is! RowSlotData) child.parentData = RowSlotData();
  }

  static RowSlotKind _kind(RenderBox child) => (child.parentData! as RowSlotData).kind;
  static double _sum(Iterable<double> values) => values.fold(0, (sum, value) => sum + value);
  bool get _stretch => _align == CrossAxisAlignment.stretch;

  /// The width of each child, in order, in a row with [constraints]. [measureFixed] returns the width of a fixed child.
  List<double> _widths(BoxConstraints constraints, double Function(RenderBox child) measureFixed) {
    final children = getChildrenAsList(), indices = List.generate(children.length, (index) => index);
    final fixed = [for (final child in children) _kind(child) == RowSlotKind.fixed];
    final natural = [for (final i in indices) fixed[i] ? measureFixed(children[i]) : children[i].getMaxIntrinsicWidth(double.infinity)];
    final total = _sum(natural), free = constraints.constrainWidth(total) - total;
    if (free >= -precisionErrorTolerance) {
      final growing = indices.where((i) => _kind(children[i]) == RowSlotKind.grows).toSet();
      return [for (final i in indices) growing.contains(i) ? natural[i] + math.max(0, free) / growing.length : natural[i]];
    }
    final open = indices.where((i) => !fixed[i] && natural[i] > 0).toSet();
    final least = [for (final i in indices) open.contains(i) ? math.min(natural[i], children[i].getMinIntrinsicWidth(double.infinity)) : natural[i]];
    final room = math.max(0.0, total + free - _sum([for (final i in indices) if (fixed[i]) natural[i]]));
    final leastOpen = _sum(open.map((i) => least[i]));
    if (leastOpen >= room) {
      // Not even the longest words fit. The browser lets such a row overflow, where nobody can reach its end; here the
      // words break. But a word that fits exactly must not: Flutter reports it some ten-thousandths of a pixel too wide.
      final factor = leastOpen - room < 0.01 ? 1.0 : room / leastOpen;
      return [for (final i in indices) open.contains(i) ? least[i] * factor : natural[i]];
    }
    final widths = [...natural];
    while (open.isNotEmpty) {
      final taken = _sum([for (final i in indices) if (!open.contains(i) && !fixed[i]) widths[i]]);
      final factor = (room - taken) / _sum(open.map((i) => natural[i]));
      final stuck = open.where((i) => natural[i] * factor < least[i]).toList();
      if (stuck.isEmpty) {
        for (final i in open) {
          widths[i] = natural[i] * factor;
        }
        break;
      }
      // A child whose longest word needs the room keeps it, and the others give up the rest.
      for (final i in stuck) {
        widths[i] = least[i];
        open.remove(i);
      }
    }
    return widths;
  }

  double _fixedIntrinsicWidth(RenderBox child) => child.getMaxIntrinsicWidth(double.infinity);

  @override
  double computeMinIntrinsicWidth(double height) =>
      _sum(getChildrenAsList().map((child) => _kind(child) == RowSlotKind.fixed ? _fixedIntrinsicWidth(child) : child.getMinIntrinsicWidth(double.infinity)));

  @override
  double computeMaxIntrinsicWidth(double height) => _sum(getChildrenAsList().map((child) => child.getMaxIntrinsicWidth(double.infinity)));

  @override
  double computeMinIntrinsicHeight(double width) => computeMaxIntrinsicHeight(width);

  @override
  double computeMaxIntrinsicHeight(double width) {
    final children = getChildrenAsList(), widths = _widths(width.isFinite ? BoxConstraints.tightFor(width: width) : const BoxConstraints(), _fixedIntrinsicWidth);
    return [for (var i = 0; i < children.length; i++) children[i].getMaxIntrinsicHeight(widths[i])].fold(0, math.max);
  }

  /// Lays the children out with [layout] and returns the size of the row. Both the real and the dry layout use it.
  (Size, List<BoxConstraints>) _arrange(BoxConstraints constraints, Size Function(RenderBox child, BoxConstraints constraints) layout) {
    final children = getChildrenAsList(), loose = BoxConstraints(maxHeight: constraints.maxHeight), fixedHeights = <RenderBox, double>{};
    final widths = _widths(constraints, (child) {
      final size = layout(child, loose);
      fixedHeights[child] = size.height;
      return size.width;
    });
    double? height;
    if (_stretch) {
      height = constraints.hasTightHeight
          ? constraints.maxHeight
          : constraints.constrainHeight([for (var i = 0; i < children.length; i++) fixedHeights[children[i]] ?? children[i].getMaxIntrinsicHeight(widths[i])].fold(0, math.max));
    }
    final slots = <BoxConstraints>[];
    var tallest = 0.0;
    for (var i = 0; i < children.length; i++) {
      final fixed = fixedHeights.containsKey(children[i]);
      slots.add(BoxConstraints(
        minWidth: fixed ? 0 : widths[i],
        maxWidth: fixed ? double.infinity : widths[i],
        minHeight: height ?? 0,
        maxHeight: height ?? constraints.maxHeight,
      ));
      tallest = math.max(tallest, layout(children[i], slots[i]).height);
    }
    return (constraints.constrain(Size(_sum(widths), height ?? tallest)), slots);
  }

  @override
  Size computeDryLayout(BoxConstraints constraints) => _arrange(constraints, (child, slot) => child.getDryLayout(slot)).$1;

  /// The distance of each child from the edge at which the row starts, and from its top.
  List<Offset> _offsets(Size size, List<Size> children) {
    final free = math.max(0.0, size.width - _sum(children.map((child) => child.width))), count = children.length;
    final between = switch (_justify) {
      MainAxisAlignment.spaceBetween => count > 1 ? free / (count - 1) : 0.0,
      MainAxisAlignment.spaceAround => count > 0 ? free / count : 0.0,
      MainAxisAlignment.spaceEvenly => free / (count + 1),
      _ => 0.0,
    };
    var start = switch (_justify) {
      MainAxisAlignment.end => free,
      MainAxisAlignment.center => free / 2,
      MainAxisAlignment.spaceAround => between / 2,
      MainAxisAlignment.spaceEvenly => between,
      _ => 0.0,
    };
    final offsets = <Offset>[];
    for (final child in children) {
      final top = switch (_align) {
        CrossAxisAlignment.end => size.height - child.height,
        CrossAxisAlignment.center => (size.height - child.height) / 2,
        _ => 0.0,
      };
      offsets.add(Offset(start, top));
      start += child.width + between;
    }
    return offsets;
  }

  @override
  void performLayout() {
    size = _arrange(constraints, (child, slot) {
      child.layout(slot, parentUsesSize: true);
      return child.size;
    }).$1;
    final children = getChildrenAsList(), offsets = _offsets(size, [for (final child in children) child.size]);
    for (var i = 0; i < children.length; i++) {
      final left = _textDirection == TextDirection.ltr ? offsets[i].dx : size.width - offsets[i].dx - children[i].size.width;
      (children[i].parentData! as RowSlotData).offset = Offset(left, offsets[i].dy);
    }
  }

  @override
  double? computeDistanceToActualBaseline(TextBaseline baseline) => defaultComputeDistanceToHighestActualBaseline(baseline);

  @override
  double? computeDryBaseline(BoxConstraints constraints, TextBaseline baseline) {
    final children = getChildrenAsList();
    final (size, slots) = _arrange(constraints, (child, slot) => child.getDryLayout(slot));
    final offsets = _offsets(size, [for (var i = 0; i < children.length; i++) children[i].getDryLayout(slots[i])]);
    double? highest;
    for (var i = 0; i < children.length; i++) {
      final distance = children[i].getDryBaseline(slots[i], baseline);
      if (distance != null) highest = math.min(highest ?? double.infinity, distance + offsets[i].dy);
    }
    return highest;
  }

  @override
  void paint(PaintingContext context, Offset offset) => defaultPaint(context, offset);

  @override
  bool hitTestChildren(BoxHitTestResult result, {required Offset position}) => defaultHitTestChildren(result, position: position);
}

/// Gives a control that has no width of its own the one that a browser gives an input for 20 characters.
///
/// A Material text field takes all the width it is offered, but answers 3 pixels when asked how much it needs, and a
/// progress bar answers nothing. A row, or a column as wide as its content, would make them invisible.
class NaturalWidth extends SingleChildRenderObjectWidget {
  const NaturalWidth({super.key, required super.child});

  @override
  RenderNaturalWidth createRenderObject(BuildContext context) => RenderNaturalWidth();
}

class RenderNaturalWidth extends RenderProxyBox {
  static const natural = 160.0, least = 96.0;

  @override
  double computeMaxIntrinsicWidth(double height) => natural;

  @override
  double computeMinIntrinsicWidth(double height) => least;
}

/// Makes its child as wide as its content, but no wider than allowed: the browser's `fit-content`.
///
/// Flutter's `IntrinsicWidth` does the same, but reports that it cannot become narrower, and then a row takes the
/// width it is missing from the other children.
class FitContent extends SingleChildRenderObjectWidget {
  const FitContent({super.key, required super.child});

  @override
  RenderFitContent createRenderObject(BuildContext context) => RenderFitContent();
}

class RenderFitContent extends RenderProxyBox {
  BoxConstraints _fit(BoxConstraints constraints) =>
      constraints.hasTightWidth ? constraints : constraints.tighten(width: child!.getMaxIntrinsicWidth(double.infinity));

  @override
  double computeMinIntrinsicHeight(double width) => computeMaxIntrinsicHeight(width);

  @override
  double computeMaxIntrinsicHeight(double width) => super.computeMaxIntrinsicHeight(math.min(width, child!.getMaxIntrinsicWidth(double.infinity)));

  @override
  Size computeDryLayout(BoxConstraints constraints) => super.computeDryLayout(_fit(constraints));

  @override
  double? computeDryBaseline(BoxConstraints constraints, TextBaseline baseline) => super.computeDryBaseline(_fit(constraints), baseline);

  @override
  void performLayout() {
    child!.layout(_fit(constraints), parentUsesSize: true);
    size = child!.size;
  }
}
