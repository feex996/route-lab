package dev.dsh.routelab;

import java.util.Comparator;
import java.util.PriorityQueue;

/** Deterministic GPX point limiting, independent of the Android file picker. */
final class GpxSampler {
    private GpxSampler() {}

    private static final class Node {
        int previous, next, version;
        boolean removed;
        Node(int previous, int next) { this.previous = previous; this.next = next; }
    }

    private static final class Candidate {
        final int index, version;
        final double importance;
        Candidate(int index, int version, double importance) {
            this.index = index; this.version = version; this.importance = importance;
        }
    }

    static double[][] limitPoints(double[][] source, int limit) {
        if (source == null || source.length < 2) throw new IllegalArgumentException("GPX 路线点不足");
        if (limit < 2) throw new IllegalArgumentException("GPX 点数上限无效");
        if (source.length <= limit) {
            double[][] copy = new double[source.length][2];
            for (int i = 0; i < source.length; i++) copy[i] = source[i].clone();
            return copy;
        }
        final Node[] nodes = new Node[source.length];
        for (int i = 0; i < source.length; i++) nodes[i] = new Node(i - 1, i + 1 < source.length ? i + 1 : -1);
        PriorityQueue<Candidate> candidates = new PriorityQueue<Candidate>(Math.min(source.length, 8192), new Comparator<Candidate>() {
            @Override public int compare(Candidate a, Candidate b) {
                int order = Double.compare(a.importance, b.importance);
                return order != 0 ? order : Integer.compare(a.index, b.index);
            }
        });
        for (int i = 1; i < source.length - 1; i++) pushCandidate(source, nodes, candidates, i);
        int count = source.length;
        while (count > limit) {
            Candidate candidate = candidates.poll();
            if (candidate == null) throw new IllegalArgumentException("GPX 路线无法抽稀到点数上限");
            Node node = nodes[candidate.index];
            if (node.removed || node.version != candidate.version) continue;
            node.removed = true;
            count--;
            Node previous = nodes[node.previous], next = nodes[node.next];
            previous.next = node.next;
            next.previous = node.previous;
            if (previous.previous >= 0) pushCandidate(source, nodes, candidates, node.previous);
            if (next.next >= 0) pushCandidate(source, nodes, candidates, node.next);
        }
        double[][] result = new double[count][2];
        int index = 0, output = 0, lastIndex = -1;
        while (index >= 0) {
            result[output++] = source[index].clone();
            lastIndex = index;
            index = nodes[index].next;
        }
        if (output != count || lastIndex != source.length - 1) throw new IllegalStateException("GPX 路线抽稀结果无效");
        return result;
    }

    private static void pushCandidate(double[][] source, Node[] nodes, PriorityQueue<Candidate> candidates, int index) {
        Node node = nodes[index];
        node.version++;
        double[] current = source[index];
        double[] previous = source[node.previous];
        double[] next = source[node.next];
        double toPrevious = RouteEngine.distanceMeters(current[0], current[1], previous[0], previous[1]);
        double toNext = RouteEngine.distanceMeters(current[0], current[1], next[0], next[1]);
        double previousBearing = Math.toRadians(RouteEngine.bearingDegrees(current[0], current[1], previous[0], previous[1]));
        double nextBearing = Math.toRadians(RouteEngine.bearingDegrees(current[0], current[1], next[0], next[1]));
        double ax = toPrevious * Math.sin(previousBearing), ay = toPrevious * Math.cos(previousBearing);
        double bx = toNext * Math.sin(nextBearing), by = toNext * Math.cos(nextBearing);
        double area = Math.abs(ax * by - ay * bx) * 0.5;
        double direct = RouteEngine.distanceMeters(previous[0], previous[1], next[0], next[1]);
        double lengthLoss = Math.max(0, toPrevious + toNext - direct);
        // Collinear out-and-back tips have zero area but can carry most of the route.
        // Both terms have square-meter units; retain geometric extent as well as bends.
        double importance = area + lengthLoss * lengthLoss;
        candidates.add(new Candidate(index, node.version, importance));
    }
}
